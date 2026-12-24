// SPDX-License-Identifier: Apache-2.0
// Called on each build host with its locally compiled binary.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { executable, targets } from '../scanner/src/native-calls.mjs';
const cwd = fileURLToPath(new URL('.', import.meta.url));
const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const target = process.platform + '-' + process.arch;
const [binary, parent, expected] = process.argv.slice(2);
if (!targets.includes(target) || target !== expected) throw Error('Unexpected build platform');
const host = /^host: (\S+)/m.exec(run('rustc', '-vV'))[1];
const {packages} = JSON.parse(run('cargo','metadata','--offline','--locked','--format-version=1','--filter-platform',host));
const notices = new Map();
for (const pkg of packages) {
  if (!pkg.source) continue;
  const dir = path.dirname(pkg.manifest_path);
  let texts = fs.readdirSync(dir).filter(name => /^(license|copying|notice)([.-]|$)/i.test(name))
    .sort().map(name => fs.readFileSync(path.join(dir,name),'utf8'));
  if (!texts.length && pkg.name.startsWith('oxc_') && pkg.version === '0.159.0' && pkg.license === 'MIT') {
    // oxc-project/oxc LICENSE at d9483516f84068f867e0a3949ac0ec53ef82aa63
    texts = [fs.readFileSync(path.join(cwd,'LICENSE-OXC'),'utf8')];
  }
  if (!texts.length) throw Error('Review notices for ' + pkg.name);
  const text = texts.join('\n');
  if (!notices.has(text)) notices.set(text, []);
  notices.get(text).push(pkg.name + ' ' + pkg.version + ' (' + pkg.license + ')');
}
const test = execFileSync(path.resolve(binary), [], {input: JSON.stringify([['ts', 'expect.soft(1)']]), encoding:'utf8'});
assert.deepEqual(JSON.parse(test), [[[0,14,2]]]);
const dest = path.join(parent,target);
fs.mkdirSync(parent, {recursive:true});
fs.mkdirSync(dest);
fs.copyFileSync(binary, path.join(dest,executable(target)));
fs.writeFileSync(path.join(dest,'THIRD-PARTY.txt'), [...notices].map(([text, names]) => names.join('\n')+'\n\n'+text).join('\n\n'));
