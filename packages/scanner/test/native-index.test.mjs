// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { sourceModel, withSharedSource, walkDirectCalls, walkSoftCalls, walkCalls,
  setCallIndexProvider, prepareCallIndexes } from '../src/source.mjs';

const bytes = Buffer.from("'😀'; outer(expect.soft(1), x?.())");
const valid = [[6,34,1],[12,26,2],[28,33,0]];
function check(rows, accepted) {
  const observations = [];
  withSharedSource(bytes, () => {
    const {source} = sourceModel(bytes, '/case.ts');
    const calls = walk => {
      const result = [];
      walk(source, node => result.push(node.getText(source)));
      return result;
    };
    assert.deepEqual(calls(walkSoftCalls), ['expect.soft(1)']);
    assert.deepEqual(calls(walkDirectCalls), ['outer(expect.soft(1), x?.())', 'expect.soft(1)']);
    assert.deepEqual(calls(walkCalls), ['outer(expect.soft(1), x?.())', 'expect.soft(1)', 'x?.()']);
  }, {rows, record: ok => observations.push(ok)});
  assert.deepEqual(observations, [accepted]);
}

test('verified UTF-16 call index drives direct, optional and soft dispatch', () => check(valid, true));
test('omitted, shifted, reordered or misclassified rows always use full Node traversal', () => {
  for (const rows of [[], valid.slice(1), [...valid].reverse(), [null, ...valid.slice(1)],
    [[5,34,1], ...valid.slice(1)], [valid[0], [12,26,1], valid[2]]]) check(rows, false);
});
test('missing or broken providers preserve the normal scanner', () => {
  try {
    setCallIndexProvider(() => { throw Error('bad response'); });
    assert.equal(prepareCallIndexes(new Map()).size, 0);
  } finally { setCallIndexProvider(undefined); }
});
