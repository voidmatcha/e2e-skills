// SPDX-License-Identifier: Apache-2.0
// Dependency-free payload verification, shared by the setup CLI and release builder.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
export const SETUP_SKILLS = ['e2e-debugger', 'e2e-reviewer', 'playwright-test-generator'];
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
export function inventory(folder, directories = []) {
  const result = {};
  function walk(directory, prefix = '') {
    if (!fs.lstatSync(directory).isDirectory() || fs.lstatSync(directory).isSymbolicLink()) throw Error(`not a regular directory: ${directory}`);
    for (const name of fs.readdirSync(directory).sort()) {
      const relative = prefix + name, target = path.join(directory, name), stat = fs.lstatSync(target);
      if (stat.isDirectory()) { directories.push(relative); walk(target, relative + '/'); }
      else if (stat.isFile()) result[relative] = hash(fs.readFileSync(target));
      else throw Error(`refusing symlink or special entry: ${target}`);
    }
  }
  walk(folder);
  return result;
}
export function verifyRuntime(root = path.resolve(here, '../setup-runtime')) {
  const directories = [];
  const actual = inventory(root, directories);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'inventory.json'), 'utf8'));
  delete actual['inventory.json'];
  const expectedDirectories = new Set(Object.keys(actual).flatMap(name => { const parts = name.split('/'); return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join('/')); }));
  if (directories.some(name => !expectedDirectories.has(name))) throw Error('unexpected empty directory in setup-runtime');
  if (manifest.version !== 1 || !manifest.files || Array.isArray(manifest.files) || Object.keys(actual).length !== Object.keys(manifest.files).length || Object.entries(actual).some(([name, digest]) => manifest.files[name]?.sha256 !== digest || manifest.files[name]?.size !== fs.statSync(path.join(root, name)).size || manifest.files[name]?.mode !== (fs.statSync(path.join(root, name)).mode & 0o777))) throw Error('setup-runtime integrity mismatch; reinstall the package or rebuild from a reviewed checkout');
  for (const required of ['scripts/dev/setup.mjs', 'install.sh', ...SETUP_SKILLS.map(name => `skills/${name}/SKILL.md`)]) if (!actual[required]) throw Error(`setup-runtime inventory missing required file: ${required}`);
  return root;
}
