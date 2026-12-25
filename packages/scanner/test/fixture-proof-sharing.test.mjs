// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createScope } from '../src/scope.mjs';
import { sourceModel, ts } from '../src/source.mjs';

const root = '/pinned-project';
function project(files) {
  const sources = new Map(Object.entries(files).map(([file, text]) => [path.join(root, file), Buffer.from(text)]));
  const manifest = { schema: 'node-candidate-inventory-v1', complete: true, errors: [],
    root: { canonical: root, requested: root, kind: 'directory' },
    candidates: [...sources].map(([file, bytes]) => ({ path: file, identity: { size: String(bytes.length), sha256: createHash('sha256').update(bytes).digest('hex') } })) };
  return { files, scope: createScope({ sources, manifest }) };
}
// Every identifier spelled `test` in a file, as nodes of an independent parse.
function roots(files, file) {
  const model = sourceModel(Buffer.from(files[file]), path.join(root, file)), found = [];
  (function visit(node) {
    if (ts.isIdentifier(node) && node.text === 'test') found.push(node);
    ts.forEachChild(node, visit);
  })(model.source);
  return found;
}
const proof = (scope, files, file, name, nth = 0) => scope.fixtureProof(path.join(root, file), roots(files, file)[nth], name);

const FIXTURES = `import { test as base } from '@playwright/test';
export const test = base.extend({
  shell: async ({ page }, use) => { await use(page); },
  patched: async ({ page }, use) => { page.goto = async () => null; await use(page); },
  tab: async ({ context }, use) => { await use(await context.newPage()); },
  mixed: async ({ page, context }, use) => { await use(page); await use(context); },
  left: async ({ right }, use) => { await use(right); },
  right: async ({ left }, use) => { await use(left); },
  helper: async ({ page }, use) => { await use(wrap(page)); },
});
`;
const SPEC = "import { test } from './fixtures';\ntest('one', async ({ shell }) => {});\ntest('two', async ({ shell, tab }) => {});\n";
const NAMES = ['shell', 'patched', 'tab', 'mixed', 'left', 'right', 'helper', 'page', 'context', 'absent'];
const files = { 'fixtures.ts': FIXTURES, 'a.spec.ts': SPEC, 'b.spec.ts': SPEC };

test('a fixture proof has one value for every root and file that reaches its chain', () => {
  const shared = project(files).scope;
  for (const name of NAMES) {
    // A scope that has answered nothing else is the reference for each query.
    const expected = proof(project(files).scope, files, 'a.spec.ts', name);
    for (const file of ['a.spec.ts', 'b.spec.ts']) {
      for (let nth = 0; nth < roots(files, file).length; nth++) {
        assert.deepEqual(proof(shared, files, file, name, nth), expected, `${name} ${file} ${nth}`);
      }
    }
  }
  assert.deepEqual(proof(shared, files, 'a.spec.ts', 'shell'), { kind: 'page', patched: [], names: ['shell', 'page'] });
  assert.deepEqual(proof(shared, files, 'a.spec.ts', 'patched'), { kind: 'page', patched: ['goto'], names: ['patched', 'page'] });
  assert.deepEqual(proof(shared, files, 'a.spec.ts', 'tab'), { kind: 'page', patched: [], names: ['tab', 'context'] });
  for (const name of ['mixed', 'left', 'right', 'helper', 'absent']) assert.equal(proof(shared, files, 'a.spec.ts', name), null, name);
});

test('the order of fixture queries never changes a proof', () => {
  const reference = new Map(NAMES.map(name => [name, proof(project(files).scope, files, 'a.spec.ts', name)]));
  for (const order of [NAMES, [...NAMES].reverse(), ['right', 'left', 'tab', 'shell', 'left', 'right', 'patched', 'helper', 'mixed']]) {
    const { scope } = project(files);
    for (const name of order) assert.deepEqual(proof(scope, files, 'b.spec.ts', name, 1), reference.get(name), name);
  }
});

test('a returned proof is a private copy', () => {
  const { scope } = project(files);
  const first = proof(scope, files, 'a.spec.ts', 'patched');
  first.patched.push('click');
  first.names.length = 0;
  first.kind = 'locator';
  assert.deepEqual(proof(scope, files, 'a.spec.ts', 'patched'), { kind: 'page', patched: ['goto'], names: ['patched', 'page'] });
});

test('a longer chain is not answered by the proof of its base', () => {
  const layered = { ...files,
    'more.ts': "import { test as base } from './fixtures';\nexport const test = base.extend({\n  shell: async ({ context }, use) => { await use(context); },\n});\n",
    'c.spec.ts': "import { test } from './more';\ntest('three', async ({ shell }) => {});\n" };
  const { scope } = project(layered);
  assert.deepEqual(proof(scope, layered, 'a.spec.ts', 'shell'), { kind: 'page', patched: [], names: ['shell', 'page'] });
  assert.deepEqual(proof(scope, layered, 'c.spec.ts', 'shell'), { kind: 'context', patched: [], names: ['shell', 'context'] });
  assert.deepEqual(proof(scope, layered, 'c.spec.ts', 'tab'), { kind: 'page', patched: [], names: ['tab', 'context'] });
  assert.deepEqual(proof(scope, layered, 'a.spec.ts', 'shell'), { kind: 'page', patched: [], names: ['shell', 'page'] });
});
