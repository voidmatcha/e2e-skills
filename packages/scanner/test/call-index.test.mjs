// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { sourceModel, withSharedSource, walkCalls, walkDirectCalls, walkMethodCalls, walkSoftCalls } from '../src/source.mjs';

const collect = (source, walk, ...kind) => {
  const result = [];
  walk(source, ...kind, node => result.push(node.getText(source)));
  return result;
};

test('one traversal sorts optional, soft and direct calls in source order', () => {
  const bytes = Buffer.from("'😀'; outer(expect.soft(1), x?.())");
  withSharedSource(bytes, () => {
    const { source } = sourceModel(bytes, '/case.ts');
    assert.deepEqual(collect(source, walkSoftCalls), ['expect.soft(1)']);
    assert.deepEqual(collect(source, walkDirectCalls), ['outer(expect.soft(1), x?.())', 'expect.soft(1)']);
    assert.deepEqual(collect(source, walkCalls), ['outer(expect.soft(1), x?.())', 'expect.soft(1)', 'x?.()']);
  });
});

test('a method group holds its own names and every computed callee', () => {
  const bytes = Buffer.from("page.goto('/'); page[name](); page.click('a'); page.goto?.('/'); other();");
  const { source } = sourceModel(bytes, '/case.ts');
  assert.deepEqual(collect(source, walkMethodCalls, 5), ["page.goto('/')", 'page[name]()']);
  assert.deepEqual(collect(source, walkMethodCalls, 7), ['page[name]()', "page.click('a')"]);
  assert.deepEqual(collect(source, walkMethodCalls, 9), ['page[name]()']);
});
