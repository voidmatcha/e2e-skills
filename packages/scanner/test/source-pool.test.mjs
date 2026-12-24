// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSourcePool, sourceModel, withSharedSource, walkCalls } from '../src/source.mjs';

test('scan models require the same path and valid, unchanged bytes', () => {
  const pool = createSourcePool();
  const bytes = Buffer.from('f(');
  const first = sourceModel(bytes, 'spec.ts', pool);
  first.diagnostics[0].message = 'changed';
  const copy = sourceModel(Buffer.from(bytes), './spec.ts', pool);
  assert.equal(copy.source, first.source);
  assert.equal(copy.checker, first.checker);
  assert.notEqual(copy.diagnostics[0].message, 'changed');
  assert.notEqual(sourceModel(bytes, 'spec.tsx', pool).source, first.source);
  assert.notEqual(sourceModel(bytes, 'spec.ts', createSourcePool()).source, first.source);
  assert.notEqual(sourceModel(bytes, 'spec.ts').source, first.source);
  bytes.write('ok');
  const next = sourceModel(bytes, 'spec.ts', pool);
  assert.notEqual(next.source, first.source);
  assert.equal(next.text, 'ok');
  assert.deepEqual(next.diagnostics, []);
  bytes[0] = 255;
  assert.throws(() => sourceModel(bytes, 'spec.ts', pool), /invalid UTF-8/);
});

test('a reused source still verifies native rows and falls back on a mismatch', () => {
  const bytes = Buffer.from('f()');
  for (const rows of [[[0, 3, 1]], []]) {
    const pool = createSourcePool();
    const initial = sourceModel(Buffer.from(bytes), 'spec.ts', pool);
    const seen = [], accepted = [];
    withSharedSource(bytes, () => {
      const { source } = sourceModel(bytes, 'spec.ts');
      assert.equal(source, initial.source);
      walkCalls(source, node => seen.push(node.getText(source)));
    }, { rows, record: ok => accepted.push(ok) }, pool);
    assert.deepEqual(seen, ['f()']);
    assert.deepEqual(accepted, [rows.length === 1]);
    assert.notEqual(sourceModel(bytes, 'spec.ts').source, initial.source);
  }
});

test('the pool stops retaining programs when its source byte budget is exhausted', () => {
  const pool = createSourcePool();
  const bytes = Buffer.alloc(2 * 1024 * 1024, 32);
  const first = sourceModel(bytes, 'large.ts', pool);
  assert.equal(sourceModel(bytes, 'large.ts', pool).source, first.source);
  const extra = () => sourceModel(Buffer.from('f()'), 'small.ts', pool);
  assert.notEqual(extra().source, extra().source);
});

test('many tiny sources also exhaust the retention limit', () => {
  const pool = createSourcePool();
  const parse = i => sourceModel(Buffer.from('f()'), `spec-${i}.ts`, pool).source;
  const first = parse(0);
  for (let i = 1; i < 256; i++) parse(i);
  assert.equal(parse(0), first);
  assert.notEqual(parse(256), parse(256));
});
