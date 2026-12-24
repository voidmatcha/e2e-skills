// SPDX-License-Identifier: Apache-2.0
// npm only. Never search the scanned directory for an executable or run npm.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const targets = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64'];
export const packageName = target => '@voidmatcha/e2e-skills-scanner-' + target;
export const executable = target => 'e2e-call-index' + (target.startsWith('win32-') ? '.exe' : '');

export function resolveEngine() {
  const target = process.platform + '-' + process.arch;
  if (!targets.includes(target)) return null;
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const name = packageName(target);
  const digest = pkg.nativeCalls?.[target];
  if (!/^[a-f0-9]{64}$/.test(digest ?? '') || pkg.optionalDependencies?.[name] !== pkg.version) return null;
  const file = createRequire(import.meta.url).resolve(name + '/package.json');
  const native = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (native.name !== name || native.version !== pkg.version) return null;
  const bin = path.join(path.dirname(file), executable(target));
  const stat = fs.lstatSync(bin);
  if (!stat.isFile() || stat.size > 32 * 1024 * 1024 ||
      createHash('sha256').update(fs.readFileSync(bin)).digest('hex') !== digest) return null;
  return bin;
}

export function nativeCalls(sources, record, bin = resolveEngine()) {
  const indexes = new Map();
  if (!bin) return indexes;
  // Bound serialization, parser memory, time and output. Leave any unindexed
  // files to Node. No paths, credentials or project configuration cross stdin.
  const paths = [], batch = [];
  let bytes = 0;
  for (const [file, data] of sources) {
    if (batch.length >= 1024) break;
    if (data.length > 1024 * 1024 || bytes + data.length > 4 * 1024 * 1024) continue;
    const ext = path.extname(file).slice(1).toLowerCase();
    if (!/^(?:[cm]?[jt]s|[jt]sx)$/.test(ext)) continue;
    const text = data.toString('utf8');
    if (!Buffer.from(text).equals(data)) continue;
    paths.push(file);
    batch.push([ext, text]);
    bytes += data.length;
  }
  if (!batch.length) return indexes;
  const input = JSON.stringify(batch);
  if (Buffer.byteLength(input) >= 16 * 1024 * 1024) return indexes;
  const result = spawnSync(bin, [], { input, cwd: path.dirname(bin), env: {}, windowsHide: true,
    timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' });
  if (result.error || result.status !== 0) return indexes;
  const rows = JSON.parse(result.stdout);
  if (!Array.isArray(rows) || rows.length !== paths.length) return indexes;
  for (const [i, file] of paths.entries()) {
    if (Array.isArray(rows[i])) indexes.set(file, { rows: rows[i], record });
  }
  return indexes;
}
