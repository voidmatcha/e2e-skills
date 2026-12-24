// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceModel, withSharedSource, walkCalls, walk, ts } from '../src/source.mjs';

test('detectors share only identical input and leave fresh diagnostics after failures', () => {
  const bytes = Buffer.from('a(');
  const parse = () => sourceModel(bytes, 'a.ts');
  let source;
  assert.throws(() => withSharedSource(bytes, () => {
    const first = parse();
    source = first.source;
    first.diagnostics[0].message = 'changed';
    assert.equal(parse().source, source);
    assert.notEqual(parse().diagnostics[0].message, 'changed');
    withSharedSource(bytes, () => assert.notEqual(parse().source, source));
    assert.equal(parse().source, source);
    throw new Error('abort batch');
  }), /abort batch/);
  assert.notEqual(parse().source, source);
  withSharedSource(bytes, () => {
    const initial = parse();
    bytes.write('ab');
    const next = parse();
    assert.notEqual(next.source, initial.source);
    assert.equal(next.text, 'ab');
    assert.deepEqual(next.diagnostics, []);
    assert.notEqual(sourceModel(bytes, 'a.tsx').source, next.source);
    bytes[0] = 255;
    assert.throws(parse, /invalid UTF-8/);
  });
});

test('call index matches full preorder even after an interrupted visitor', () => {
  const { source } = sourceModel(Buffer.from('a(b(c()), d?.()); e()'), 'a.ts');
  const expected = [], actual = [];
  walk(source, node => { if (ts.isCallExpression(node)) expected.push(node); });
  assert.equal(expected.length, 5);
  assert.throws(() => walkCalls(source, () => { throw new Error('stop'); }), /stop/);
  walkCalls(source, node => actual.push(node));
  assert.equal(actual.length, expected.length);
  expected.forEach((node, i) => assert.equal(actual[i], node));
});
