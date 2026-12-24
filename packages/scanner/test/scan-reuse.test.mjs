// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createReceivers } from '../src/receivers.mjs';
import { withSharedSource, resetReceivers, sourceModel, walkMethodCalls } from '../src/source.mjs';

test('receiver reuse stops at a change in scope, bytes, name, failure or batch', () => {
  const bytes = Buffer.from('a()');
  const scope = {};
  const receivers = () => createReceivers(bytes, 'case.ts', { scope });
  let last;
  withSharedSource(bytes, () => {
    const first = receivers();
    assert.equal(receivers(), first);
    assert.notEqual(createReceivers(bytes, 'case.ts', { scope: {} }), first);
    const second = receivers();
    assert.notEqual(createReceivers(bytes, 'case.tsx', { scope }), second);
    const third = receivers();
    bytes[0] = 98;
    const changed = receivers();
    assert.notEqual(changed, third);
    assert.equal(changed.source.text, 'b()');
    resetReceivers(bytes);
    last = receivers();
    assert.notEqual(last, changed);
    withSharedSource(bytes, () => assert.notEqual(receivers(), last));
    assert.equal(receivers(), last);
  });
  withSharedSource(bytes, () => assert.notEqual(receivers(), last));
});

test('computed calls keep original order and an incorrect method hint disables filtering', () => {
  const bytes = Buffer.from("p.click(); p['wait'](); p.goto()");
  for (const correct of [true, false]) {
    const rows = [[0,9,correct ? 7 : 5], [11,22,3], [24,32,5]];
    let accepted;
    withSharedSource(bytes, () => {
      const {source} = sourceModel(bytes, 'case.ts');
      const names = [];
      walkMethodCalls(source, 5, n => names.push(n.getText(source)));
      assert.equal(accepted, correct);
      assert.deepEqual(names, correct ? ["p['wait']()", 'p.goto()'] : ['p.click()', "p['wait']()", 'p.goto()']);
    }, {rows, record: value => { accepted = value; }});
  }
});
