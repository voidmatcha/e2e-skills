// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createReceivers } from '../src/receivers.mjs';
import { createScope } from '../src/scope.mjs';
import { inventory } from '../src/inventory.mjs';
import { ts, walk } from '../src/source.mjs';

function classify(t, body, { reverse = false } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-stable-let-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'case.spec.ts');
  const bytes = Buffer.from(`import {test} from '@playwright/test';test('case',async({page})=>{${body}});`);
  fs.writeFileSync(file, bytes);
  const scope = createScope({ manifest: inventory(root), sources: new Map([[file, bytes]]) });
  const receivers = createReceivers(bytes, file, { scope });
  const reads = [];
  walk(receivers.source, node => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'inspect')
      reads.push(node.arguments[0]);
  });
  if (reverse) reads.reverse();
  return reads.map(node => receivers.expression(node));
}

test('initialized never-written lexical let aliases prove Page and Locator receivers', t => {
  assert.deepEqual(classify(t, `let screen=page;inspect(screen);let row=screen.getByRole('row');inspect(row);`)
    .map(value => [value.kind, value.complete]), [['page', true], ['locator', true]]);
});

test('custom lookalikes and shadowed let names do not acquire Playwright identity', t => {
  const values = classify(t, `let row=page.locator('x');inspect(row);{let row={click(){}};inspect(row);}let screen={locator(){return {}}};inspect(screen);`);
  assert.equal(values[0].kind, 'locator');
  for (const value of values.slice(1)) assert.ok(!['page', 'locator'].includes(value.kind));
});

test('all binding and property writes invalidate initialized let receiver proof', t => {
  for (const write of [
    'row=custom;', '({row}=custom);', '[row]=custom;',
    'row.click=custom;', 'delete row.click;', 'Object.assign(row,{click:custom});',
    'const alias=row;alias.click=custom;', 'const alias=row;Reflect.set(alias,"click",custom);',
  ]) {
    const [value] = classify(t, `let row=page.locator('x');${write}inspect(row);`);
    assert.equal(value.kind, 'unknown', write);
    assert.equal(value.complete, false, write);
  }
});

test('TDZ, own initializer, var, uninitialized lets and closure reads remain unresolved', t => {
  for (const body of [
    `inspect(row);let row=page.locator('x');`,
    `let row=(inspect(row),page.locator('x'));`,
    `var row=page.locator('x');inspect(row);`,
    `let registration=test;inspect(registration);`,
    `let row;row=page.locator('x');inspect(row);`,
    `let row=page.locator('x');const later=()=>inspect(row);`,
    `const early=()=>inspect(row);early();let row=page.locator('x');`,
  ]) {
    const [value] = classify(t, body);
    assert.ok(!['page', 'locator'].includes(value.kind), body);
    assert.equal(value.complete, false, body);
  }
});

test('receiver cache cannot promote earlier or nested reads after a successful let read', t => {
  const body = `inspect(row);let row=page.locator('x');inspect(row);const later=()=>inspect(row);`;
  assert.deepEqual(classify(t, body).map(value => value.kind), ['unknown', 'locator', 'unknown']);
  assert.deepEqual(classify(t, body, { reverse: true }).map(value => value.kind), ['unknown', 'locator', 'unknown']);
  const [valid, early] = classify(t, `inspect(row);let row=page.locator('x');inspect(row);`, { reverse: true });
  assert.equal(valid.kind, 'locator');
  assert.equal(early.kind, 'unknown');
});

test('dynamic lexical execution cannot prove a stable let receiver', t => {
  for (const dynamic of [
    `eval('row=0');`, `(eval)('row=0');`,
    `const change=()=>eval('row=0');change();`,
    `with({row:custom}) inspect(row);`,
  ]) {
    const values = classify(t, `let row=page.locator('x');${dynamic}inspect(row);`);
    for (const value of values) assert.ok(!['page', 'locator'].includes(value.kind), dynamic);
  }
  assert.equal(classify(t, `let row=page.locator('x');obj.eval('unrelated');inspect(row);`)[0].kind, 'locator');
});


test('initialized lexical let remains proven in descendant blocks, never sibling blocks or closures', t => {
  assert.deepEqual(classify(t, `let row=page.locator('x');if(true){inspect(row);}for(let i=0;i<1;i++){inspect(row);}try{inspect(row);}finally{inspect(row);}`)
    .map(value => value.kind), ['locator', 'locator', 'locator', 'locator']);
  const [shadow, outer] = classify(t, `let row=page.locator('x');{let row=custom;inspect(row);}inspect(row);`);
  assert.equal(shadow.complete, false);
  assert.equal(outer.kind, 'locator');
});
