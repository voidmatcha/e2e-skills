// SPDX-License-Identifier: Apache-2.0
// Build fresh npm package directories only. Never change the source manifest.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildSetupRuntime } from '../scanner/scripts/build-setup-runtime.mjs';
import { executable, packageName, targets } from '../scanner/src/native-calls.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const scanner = path.join(repo, 'packages/scanner');
const pkg = JSON.parse(fs.readFileSync(path.join(scanner, 'package.json'), 'utf8'));
const [input, output, mode, ...extra] = process.argv.slice(2);
if (!input || !output || extra.length || !['--local', '--matrix'].includes(mode)) {
  throw Error('Usage: node stage.mjs INPUT NEW_OUTPUT --local|--matrix');
}
const host = process.platform + '-' + process.arch;
const selected = mode === '--local' ? [host] : targets;
const version = pkg.version === '3.12.0' && mode === '--matrix' ? pkg.version : '3.12.0-dev.0';
const manifest = (dir, data) => fs.writeFileSync(path.join(dir, 'package.json'),
  JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
fs.mkdirSync(output);
const nativeCalls = {}, optionalDependencies = {};
for (const target of selected) {
  if (!targets.includes(target)) throw Error('Unsupported build host');
  const [os, cpu] = target.split('-');
  const file = executable(target);
  const src = path.join(input, target, file);
  if (!fs.lstatSync(src).isFile()) throw Error('Expected a regular native executable');
  const bytes = fs.readFileSync(src);
  if (!bytes.length || bytes.length > 32 * 1024 * 1024) throw Error('Invalid binary size');
  const dir = path.join(output, target);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, file), bytes, { mode: 0o755 });
  for (const name of ['LICENSE', 'NOTICE']) fs.copyFileSync(path.join(scanner, name), path.join(dir, name));
  const notices = path.join(input, target, 'THIRD-PARTY.txt');
  if (!fs.lstatSync(notices).isFile() || !fs.statSync(notices).size) throw Error('Missing dependency notices');
  fs.copyFileSync(notices, path.join(dir, 'THIRD-PARTY.txt'));
  const name = packageName(target);
  manifest(dir, {name, version, license: pkg.license, repository: pkg.repository,
    os: [os], cpu: [cpu], ...(os === 'linux' ? {libc:['glibc']} : {}), files:[file,'LICENSE','NOTICE','THIRD-PARTY.txt']});
  optionalDependencies[name] = version;
  nativeCalls[target] = createHash('sha256').update(bytes).digest('hex');
}
const main = path.join(output, 'scanner');
fs.mkdirSync(main);
for (const name of pkg.files) {
  if (name !== 'setup-runtime/') fs.cpSync(path.join(scanner, name), path.join(main, name), {recursive:true});
}
buildSetupRuntime(repo, path.join(main, 'setup-runtime'));
const {scripts, ...metadata} = pkg;
manifest(main, {...metadata, version, optionalDependencies, nativeCalls,
  publishConfig: {...pkg.publishConfig, tag: version.includes('-') ? 'next' : 'latest'}});
