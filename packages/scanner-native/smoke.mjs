// SPDX-License-Identifier: Apache-2.0
// Test the packed main and host tarballs, including missing and corrupt engines.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { executable, packageName } from '../scanner/src/native-calls.mjs';

const [input, output, mode, ...extra] = process.argv.slice(2);
if (!input || !output || extra.length || (mode !== undefined && mode !== '--archives')) {
  throw Error('Usage: node smoke.mjs STAGE_OR_ARCHIVES NEW_OUTPUT [--archives]');
}
const stage = path.resolve(input), work = path.resolve(output);
const target = process.platform + '-' + process.arch;
const main = '@voidmatcha/e2e-skills-scanner';
const cli = process.env.NATIVE_NPM_CLI && path.resolve(process.env.NATIVE_NPM_CLI);
const npm = (cwd, ...args) => execFileSync(cli ? process.execPath : 'npm', [...(cli ? [cli] : []), ...args, '--ignore-scripts', '--no-audit', '--no-fund', '--offline'],
  { cwd, encoding: 'utf8' });
fs.mkdirSync(work);
const packs = path.join(work, 'packs');
fs.mkdirSync(packs);
function pack(name) {
  if (mode === '--archives') {
    const receipts = JSON.parse(fs.readFileSync(path.join(stage, name + '.json'), 'utf8'));
    assert.ok(Array.isArray(receipts) && receipts.length === 1);
    const [receipt] = receipts;
    assert.equal(receipt.name, name === 'scanner' ? main : packageName(target));
    const source = JSON.parse(fs.readFileSync(new URL('../scanner/package.json', import.meta.url), 'utf8'));
    assert.equal(receipt.version, source.version);
    assert.equal(receipt.id, receipt.name + '@' + source.version);
    assert.match(receipt.filename, /^[a-z0-9_.-]+\.tgz$/);
    const archive = path.join(stage, receipt.filename);
    assert.ok(fs.lstatSync(archive).isFile());
    const digest = createHash('sha512').update(fs.readFileSync(archive)).digest('base64');
    assert.equal(receipt.integrity, 'sha512-' + digest);
    return archive;
  }
  const filename = npm(path.join(stage,name), 'pack', '--silent', '--pack-destination', packs).trim();
  assert.match(filename, /^[a-z0-9_.-]+\.tgz$/);
  return path.join(packs, filename);
}
const root = pack('scanner'), native = pack(target);
const project = path.join(work, process.platform === 'win32' ? 'cases é' : 'cases');
fs.mkdirSync(project);
fs.writeFileSync(path.join(project, 'package.json'), '{"private":true}');
fs.writeFileSync(path.join(project,'a.spec.ts'), `import { test, expect } from '@playwright/test';
test('😀',async ({page})=>{
  expect.soft(1).toBe(2);
  await page.waitForTimeout(100);
  page?.click?.('#x');
});`);
fs.writeFileSync(path.join(project,'b.cy.js'), "it('x',()=>{ cy.wait(150); cy.get('#x').click({force:true}); });");
function install(dir, include) {
  const host = path.join(work,dir);
  fs.mkdirSync(host);
  fs.writeFileSync(path.join(host,'package.json'),'{"private":true}');
  npm(host,'install',root,...(include ? [native] : ['--omit=optional']));
  return path.join(host,'node_modules');
}
const full = install('full', true);
const fallback = install('fallback', false);
assert.ok(!fs.existsSync(path.join(fallback,packageName(target))));
function scan(modules, count, nodeOnly=false, alias=false) {
  const entry = path.join(modules,main,'src',alias ? 'npm-scan.mjs' : 'setup-cli.mjs');
  const result = spawnSync(process.execPath, [entry,alias ? '--scan' : 'scan',project,'--format','json','--fail-on','none'],
    {cwd:project, encoding:'utf8', env:{PATH:process.env.PATH,E2E_SKILLS_ENGINE_TRACE:'1',
      ...(nodeOnly ? {E2E_SKILLS_ENGINE:'node'} : {})}});
  assert.equal(result.stderr.trim(),'call-index rust='+count+' rejected=0');
  return [result.status, result.stdout];
}
const base = scan(fallback,0);
assert.equal(base[0],0);
assert.ok(JSON.parse(base[1]).findings.some(f=>f.patternId==='#18'));
assert.deepEqual(scan(full,2),base);
assert.deepEqual(scan(full,2,false,true),base);
assert.deepEqual(scan(full,0,true),base);
fs.writeFileSync(path.join(project,'broken.spec.ts'),'test.only(');
const incomplete = scan(fallback,0);
assert.equal(incomplete[0],2);
assert.equal(JSON.parse(incomplete[1]).status,'INCOMPLETE');
assert.deepEqual(scan(full,2),incomplete);
fs.appendFileSync(path.join(full,packageName(target),executable(target)), 'corrupt test copy');
assert.deepEqual(scan(full,0),incomplete);
console.log('PASS packed Rust, alias, Node fallback, opt-out, parse error and digest mismatch');
