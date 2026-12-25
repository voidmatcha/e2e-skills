// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openWindowsFile, localWindowsPath, validSourcePath } from '../src/project-context.mjs';

const file = 'C:\\test files\\예제.spec.ts';
test('only drive-qualified Windows paths permit a drive colon', () => {
  assert.ok(localWindowsPath(file));
  assert.equal(validSourcePath(file), process.platform === 'win32');
  for (const path of ['a.ts:stream', 'C:foo.ts', 'C:\\a.ts:b', 'C:\\x\nb.ts',
    'C:\\NUL.ts', 'C:\\dir.\\a.ts', 'C:\\..\\b.ts', 'C:\\com1 .ts',
    '\\\\host\\share\\a.ts', '\\\\?\\C:\\a.ts', '\\\\.\\pipe\\file']) {
    assert.equal(localWindowsPath(path), false, path);
  }
});

test('Windows read rejects links, redirection and entry or handle swaps before returning a descriptor', t => {
  const regular = { isFile: () => true, isSymbolicLink: () => false, ino: 1n, dev: 2n };
  let entry, opened, next, canonical, opens = 0, closes = 0;
  t.mock.method(fs, 'lstatSync', () => entry);
  const realpath = () => file;
  t.mock.method(fs.realpathSync, 'native', () => canonical);
  t.mock.method(fs, 'realpathSync', realpath);
  t.mock.method(fs, 'openSync', () => { opens++; entry = next; return 99; });
  t.mock.method(fs, 'fstatSync', () => opened);
  t.mock.method(fs, 'closeSync', fd => { assert.equal(fd, 99); closes++; });
  canonical = file;
  entry = { ...regular, isSymbolicLink: () => true };
  assert.throws(() => openWindowsFile(file), /unsafe/);
  entry = regular;
  canonical = 'C:\\other.ts';
  assert.throws(() => openWindowsFile(file), /unsafe/);
  assert.equal(opens, 0);
  canonical = file;
  opened = { ...regular, ino: 3n };
  next = regular;
  assert.throws(() => openWindowsFile(file), /identity drift/);
  opened = regular;
  next = { ...regular, dev: 3n };
  assert.throws(() => openWindowsFile(file), /identity drift/);
  assert.equal(closes, 2);
  entry = next = regular;
  assert.equal(openWindowsFile(file), 99);
});
