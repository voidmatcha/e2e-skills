// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createReceivers } from '../src/receivers.mjs';
import { withSharedSource, resetReceivers } from '../src/source.mjs';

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
