// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { PATTERN_TITLES, CHECK_NOTES } from '../src/pattern-titles.mjs';
import { explain } from '../src/review-view.mjs';

const cli = fileURLToPath(new URL('../src/setup-cli.mjs', import.meta.url));
const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-options-')));
const file = 'flow.spec.ts';
const body = `import { test, expect } from '@playwright/test';
test.only('change', async ({page}) => {
  // adminSave()
  await page.waitForTimeout(50);
  await api.adminSave();
  await expect(page.getByRole('status')).toBeVisible();
});`;
fs.writeFileSync(path.join(folder,file), body);
function run(args, input = '') {
  const r = spawnSync(process.execPath,[cli,...args],{cwd:folder,encoding:'utf8',input,timeout:60000});
  assert.ifError(r.error);
  return r;
}
test('catalog guidance is available without a scan',()=>{
  for (const id of [...Object.keys(PATTERN_TITLES),...Object.keys(CHECK_NOTES)]) {
    assert.ok(explain(id).suggestion);
    assert.ok(explain(id).title);
  }
  assert.match(run(['explain','#4f']).stdout,/Locator/);
  assert.equal(run(['explain','#99']).status,2);
});
test('the selected gate and advisory rules cannot clear a full-scan failure',()=>{
  const before = run(['scan',file]);
  assert.equal(before.status,1,before.stderr);
  const args = ['scan',file,'--changed-lines',file+':4-5','--review-call','adminSave','--explain'];
  const r=run(args);
  assert.equal(r.status,1,r.stderr);
  const {reviewView, ...report}=JSON.parse(r.stdout);
  assert.deepEqual(report,JSON.parse(before.stdout));
  assert.equal(reviewView.changedLines.exitCode,0);
  assert.deepEqual(reviewView.changedLines.indexes.map(i=>report.findings[i].line),[4]);
  assert.deepEqual(reviewView.projectRules.matches.map(m=>m.line),[5]);
  assert.equal(JSON.parse(run([...args,'--changed-lines',file+':2']).stdout).reviewView.changedLines.exitCode,1);
  const prior=JSON.parse(r.stdout);
  prior.reviewView.outcomes=[{index:0,result:'reproduced'}];
  const replay=run([...args,'--previous-review'],JSON.stringify(prior));
  assert.equal(replay.status,1);
  const history=JSON.parse(replay.stdout).reviewView.previous;
  assert.equal(history.repeated.length,report.findings.length);
  assert.deepEqual(history.outcomes,[{index:0,result:'reproduced'}]);
  prior.sourceHashes[0].sha256='0'.repeat(64);
  assert.deepEqual(JSON.parse(run([...args,'--previous-review'],JSON.stringify(prior)).stdout).reviewView.previous.repeated,[]);
});
test('bad options and invalid history fail closed',()=>{
  for(const args of [['--changed-lines',file+':9-2'],['--changed-lines','other.ts:1'],
      ['--review-call','x()'],['--previous-review'],['--explain','--format','text']])
    assert.equal(run(['scan',file,...args],'invalid').status,2,args.join(' '));
});
test('incomplete inputs cannot pass the changed-line gate',()=>{
  const name='missing.spec.ts';
  fs.writeFileSync(path.join(folder,name),"import {test} from './missing';\ntest('a',()=>{});");
  const r=run(['scan',name,'--changed-lines',name+':1','--allow-incomplete']);
  const report=JSON.parse(r.stdout);
  assert.equal(report.status,'INCOMPLETE');
  assert.equal(report.reviewView.changedLines.exitCode,2);
  assert.ok(report.reviewView.diagnostics.length);
});
