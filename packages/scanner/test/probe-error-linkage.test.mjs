// SPDX-License-Identifier: Apache-2.0
// Authored native-report contract fixtures, not browser or model accuracy evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {prepare, execute} from '../scripts/run-probe.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const linked = {message:'AssertionError: expected transfer but received old',location:{file:'test.spec.ts',line:25,column:3}};
async function probe(t, {format='playwright-json', errors=[linked], restoredErrors=errors, correct=false, observerFault, nativeFault, mode='behavior-fault', location='test.spec.ts:25:3', spec='test.spec.ts', specText='WORKS', expectedFailure, failedStatus='failed'}={}) {
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'probe-linkage-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'source'),out=path.join(root,'out');fs.mkdirSync(source);fs.mkdirSync(out);
  const native=`import fs from 'node:fs';
const changed=fs.readFileSync(${JSON.stringify(mode==='behavior-fault'?'app.js':'test.spec.ts')},'utf8').includes('BROKEN');
const failed=${correct?'changed':'!changed'},status=failed?${JSON.stringify(failedStatus)}:'passed';
const errors=JSON.parse(JSON.stringify(failed?(process.env.E2E_PROBE_PHASE==='restored'?${JSON.stringify(restoredErrors)}:${JSON.stringify(errors)}):[]).replaceAll('{project}',process.cwd()));
const report=${JSON.stringify(format)}==='playwright-json'
 ?{config:{workers:1},suites:[{specs:[{title:'transfer',file:'test.spec.ts',tests:[{expectedStatus:'passed',results:[{status,retry:0,errors}]}]}]}]}
 :{totalTests:1,totalPending:0,totalSkipped:0,totalPassed:Number(!failed),totalFailed:Number(failed),runs:[{spec:{relative:'test.spec.ts'},tests:[{title:['transfer'],state:status,displayError:errors[0],attempts:[{state:status,error:errors[1]}]}]}]};
if (${JSON.stringify(nativeFault)}==='missing-report' && process.env.E2E_PROBE_PHASE==='fault') process.exit(0);
fs.writeFileSync(process.env.E2E_PROBE_REPORT,${JSON.stringify(nativeFault)}==='malformed-report' && process.env.E2E_PROBE_PHASE==='fault'?'not JSON':JSON.stringify(report));
process.exitCode=failed?1:0;
if (${JSON.stringify(nativeFault)}==='exit-mismatch' && process.env.E2E_PROBE_PHASE==='fault') process.exitCode=1;
if (${JSON.stringify(nativeFault)}==='timeout' && process.env.E2E_PROBE_PHASE==='fault') await new Promise(resolve=>setTimeout(resolve,30000));`.replaceAll('test.spec.ts',spec);
  const observer=`import fs from 'node:fs';import {createHash} from 'node:crypto';
const broken=fs.readFileSync('app.js','utf8').includes('BROKEN'),value=JSON.stringify({actual:broken?'old':'transferred'});
fs.writeFileSync('observation.json',value);
// Synthetic runtime receipt; not browser execution evidence.
const reachability=JSON.parse(process.env.E2E_PROBE_REACHABILITY??'null');
if(broken&&reachability) fs.appendFileSync(reachability.artifact,JSON.stringify({token:reachability.token,path:reachability.path,edit_index:0,phase:reachability.phase,project:reachability.project,url:'synthetic://fixture'})+'\\n');
const observation={project:process.cwd(),promised_effect:!broken,fault_reached:broken,evidence:[{path:'observation.json',sha256:createHash('sha256').update(value).digest('hex')}]};
${observerFault==='provenance'?"observation.project+='/wrong';":observerFault==='hash'?"observation.evidence[0].sha256='0'.repeat(64);":observerFault==='missing-evidence'?'observation.evidence=[];':observerFault==='wrong-token'?"if (broken && reachability) fs.writeFileSync(reachability.artifact,JSON.stringify({...reachability,edit_index:0,token:'wrong',url:'synthetic://fixture'})+'\\n');":''}
console.log(JSON.stringify(observation));${observerFault==='exit'?'process.exitCode=1;':''}`;
  const files={'app.js':'function action() { WORKS; }',[spec]:specText,'README.md':'copy transfers content','native.mjs':native,'observer.mjs':observer};
  for(const [name,value] of Object.entries(files))fs.writeFileSync(path.join(source,name),value);
  const plan={version:1,source,test_selector:'transfer',test_paths:[spec],mode,promise:{path:'README.md',quote:files['README.md'],sha256:sha(files['README.md'])},edits:[{path:mode==='behavior-fault'?'app.js':spec,before:mode==='behavior-fault'?'WORKS;':'WORKS',after:mode==='behavior-fault'?'BROKEN;':'BROKEN',sha256:sha(mode==='behavior-fault'?files['app.js']:'WORKS'),kind:mode==='behavior-fault'?'source':'test'}],test:{argv:[process.execPath,'native.mjs'],timeout_seconds:5,source:{path:'native.mjs',sha256:sha(native)}},...(mode==='behavior-fault'?{reachability:{kind:'browser-binding',edit_path:'app.js'},observer:{argv:[process.execPath,'observer.mjs'],source:{path:'observer.mjs',sha256:sha(observer)}}}:{}),report:{format,path:'native-report.json'},expected_failure:{spec,title:'transfer',locator:{location},kind:'assertion',values:{expected:{type:'string',value:'transfer'},actual:{type:'string',relation:'different'}},...expectedFailure}};
  if (nativeFault==='timeout') plan.test.timeout_seconds=1;
  const result=await execute(plan,prepare(plan),out);
  if (nativeFault==='timeout') {
    const receipt=JSON.parse(fs.readFileSync(path.join(out,'fault/test/command.json'),'utf8'));
    assert.equal(receipt.timeout,true);assert.equal(receipt.exit_code,null);
  }
  return result;
}
const noSignal=result=>{assert.equal(result.verdict,'CANNOT_VERIFY');assert.equal(result.behavior_comparison,undefined);assert.equal(result.behavior_proof,false);assert.equal(result.original_source_unchanged,true);};
for(const format of ['playwright-json','cypress-json']) {
  test(`${format}: linked inversion retains diagnostic without behavior proof`,async t=>{
    const r=await probe(t,{format});assert.equal(r.verdict,'CANNOT_VERIFY');assert.equal(r.behavior_comparison?.classification,'INVERTED_RESPONSE');assert.equal(r.behavior_proof,false);
  });
  test(`${format}: exact line-only anchor accepts an optional native column`,async t=>{
    const r=await probe(t,{format,location:'test.spec.ts:25'});assert.equal(r.behavior_comparison?.classification,'INVERTED_RESPONSE');
  });
  test(`${format}: legitimate behavior test still detects the fault`,async t=>{
    const r=await probe(t,{format,correct:true});assert.equal(r.verdict,'DETECTED');assert.equal(r.behavior_comparison,undefined);assert.equal(r.behavior_proof,true);
  });
  test(`${format}: matcher and location in separate errors cannot establish inversion`,async t=>{
    noSignal(await probe(t,{format,errors:[{message:'expected transfer but received old'}, {message:'unrelated failure',location:linked.location}]}));
  });
  test(`${format}: restored failure must independently link the assertion`,async t=>{
    noSignal(await probe(t,{format,restoredErrors:[{message:'unrelated failure'}]}));
  });
  test(`${format}: line number prefix is not the same failure location`,async t=>{
    noSignal(await probe(t,{format,location:'test.spec.ts:7',errors:[{message:'expected transfer but received old',location:{file:'test.spec.ts',line:70,column:3}}]}));
  });
  test(`${format}: column number prefix is not the same failure location`,async t=>{
    noSignal(await probe(t,{format,errors:[{message:'expected transfer but received old',location:{file:'test.spec.ts',line:25,column:30}}]}));
  });
  test(`${format}: source snippet alone does not establish the failure matcher`,async t=>{
    noSignal(await probe(t,{format,errors:[{message:'unrelated failure',snippet:'expected transfer but received old',location:linked.location}]}));
  });
  test(`${format}: matcher in an ANSI native message code frame is not failure evidence`,async t=>{
    noSignal(await probe(t,{format,errors:[{message:'unrelated failure\n\u001b[31m> 25 | expect(other); expect(transfer); // expected transfer but received old\u001b[39m\n     | ^\n    at test.spec.ts:25:3'}]}));
  });
  test(`${format}: literal filename punctuation is not a regex wildcard`,async t=>{
    noSignal(await probe(t,{format,errors:[{message:'expected transfer but received old',location:{file:'testXspecYts',line:25,column:3}}]}));
  });
  for (const file of ['other/test.spec.ts','/other/test.spec.ts','../test.spec.ts','{project}/other/test.spec.ts','other test.spec.ts','{project}/other test.spec.ts','other/at test.spec.ts','other/(test.spec.ts']) {
    test(`${format}: another file ${file} cannot satisfy a relative location anchor`,async t=>{
      noSignal(await probe(t,{format,errors:[{message:'expected transfer but received old',location:{file,line:25,column:3}}]}));
    });
  }
  for (const file of ['{project}/test.spec.ts','./test.spec.ts']) {
    test(`${format}: matching phase file ${file} preserves linked inversion`,async t=>{
      const r=await probe(t,{format,errors:[{message:'expected transfer but received old',location:{file,line:25,column:3}}]});
      assert.equal(r.behavior_comparison?.classification,'INVERTED_RESPONSE');
      assert.equal(r.verdict,'CANNOT_VERIFY'); assert.equal(r.behavior_proof,false);
    });
  }
  test(`${format}: delimiter-looking path inside a text-only stack cannot establish inversion`,async t=>{
    for (const error of ['expected transfer but received old\n    at Context.run (other/at test.spec.ts:25:3)','expected transfer but received old\nother at test.spec.ts:25:3'])
      noSignal(await probe(t,{format,errors:[error]}));
  });
  test(`${format}: an absolute phase location in a text-only stack preserves inversion`,async t=>{
    const r=await probe(t,{format,errors:['expected transfer but received old\n    at Context.run ({project}/test.spec.ts:25:3)']});
    assert.equal(r.behavior_comparison?.classification,'INVERTED_RESPONSE');
  });
  test(`${format}: a location written in the message cannot outrank a real stack frame in another file`,async t=>{
    noSignal(await probe(t,{format,errors:['AssertionError: expected transfer but received old at test.spec.ts:25:3\n    at Context.run (helpers.ts:3:9)']}));
  });
  test(`${format}: a parenthesised location in the message cannot outrank a real stack frame in another file`,async t=>{
    noSignal(await probe(t,{format,errors:['AssertionError: expected transfer but received old (test.spec.ts:25:3)\n    at Context.run (helpers.ts:3:9)']}));
  });
  test(`${format}: a parenthesised message location links only when no stack frame exists`,async t=>{
    const r=await probe(t,{format,errors:['AssertionError: expected transfer but received old (test.spec.ts:25:3)']});
    assert.equal(r.behavior_comparison?.classification,'INVERTED_RESPONSE');
  });
  for (const frame of ['at async {project}/test.spec.ts:25:3','at file://{project}/test.spec.ts:25:3'])
    test(`${format}: Node frame shape "${frame.split('{')[0]}" preserves inversion`,async t=>{
      const r=await probe(t,{format,errors:['expected transfer but received old\n    '+frame]});
      assert.equal(r.behavior_comparison?.classification,'INVERTED_RESPONSE');
    });
  test(`${format}: genuine matching file with spaces and parentheses preserves inversion`,async t=>{
    const spec='test copy (one).spec.ts';
    const r=await probe(t,{format,spec,location:spec+':25:3',errors:[{message:'expected transfer but received old',location:{file:'{project}/'+spec,line:25,column:3}}]});
    assert.equal(r.behavior_comparison?.classification,'INVERTED_RESPONSE');
  });
}
test('Cypress displayError string establishes the same linked inversion',async t=>{
  const r=await probe(t,{format:'cypress-json',errors:['AssertionError: expected transfer but received old at test.spec.ts:25:3']});assert.equal(r.behavior_comparison?.classification,'INVERTED_RESPONSE');
});
test('Cypress attempts error establishes the same linked inversion',async t=>{
  const r=await probe(t,{format:'cypress-json',errors:[null,linked]});assert.equal(r.behavior_comparison?.classification,'INVERTED_RESPONSE');
});
for(const observerFault of ['exit','provenance','hash'])test(`invalid observer ${observerFault} cannot establish inversion`,async t=>noSignal(await probe(t,{observerFault})));
for(const format of ['playwright-json','cypress-json']) {
  for(const nativeFault of ['missing-report','malformed-report','exit-mismatch','timeout']) {
    test(`${format}: ${nativeFault} cannot establish inversion from an otherwise inverted run`,async t=>{
      const result=await probe(t,{format,nativeFault});noSignal(result);
      assert.equal(typeof result.error,'string');
      if (nativeFault==='missing-report') assert.match(result.error,/native report missing/);
      if (['exit-mismatch','timeout'].includes(nativeFault)) assert.match(result.error,/native exit\/report mismatch/);
    });
  }
  for(const observerFault of ['missing-evidence','wrong-token']) {
    test(`${format}: observer ${observerFault} cannot establish inversion`,async t=>noSignal(await probe(t,{format,observerFault})));
  }
}
test('V2 inversion-shaped outcomes cannot establish a V3 diagnostic',async t=>noSignal(await probe(t,{mode:'assertion-mutation'})));

// Captured Cypress 15.19 default-webpack frame shape, independently exercised
// by the local browser canary; authored tests below are not accuracy evidence.
for (const correct of [false,true]) test(`Cypress exact default-webpack frame supports ${correct?'fault detection':'inversion diagnosis'}`,async t=>{
  const r=await probe(t,{format:'cypress-json',correct,errors:['AssertionError: expected transfer but received old\n    at Context.eval (webpack:///./test.spec.ts:25:3)']});
  assert.equal(r.verdict,correct?'DETECTED':'CANNOT_VERIFY');
  if (!correct) assert.equal(r.behavior_comparison?.classification,'INVERTED_RESPONSE');
});
for (const frame of ['webpack:///./other/test.spec.ts:25:3','webpack:///./../test.spec.ts:25:3','webpack://other/./test.spec.ts:25:3','webpack:///./test.spec.ts:250:3','webpack:///./test.spec.ts:25:30','webpack:///./test.spec.ts?other:25:3','webpack:///./%74est.spec.ts:25:3']) test(`Cypress nonmatching webpack frame stays unverified: ${frame}`,async t=>{
  noSignal(await probe(t,{format:'cypress-json',errors:['AssertionError: expected transfer but received old\n    at Context.eval ('+frame+')']}));
});
test('Playwright cannot adopt a Cypress webpack source identity',async t=>{
  noSignal(await probe(t,{errors:['AssertionError: expected transfer but received old\n    at Context.eval (webpack:///./test.spec.ts:25:3)']}));
});

// Playwright web-first assertions retry until their own timeout, so the expected
// assertion failure carries "Timeout" wording. Message shapes below copy the native
// reports of two human-confirmed OSS fault runs (Playwright 1.5x JSON reporter),
// with the absolute phase path replaced by {project}; they are not accuracy evidence.
const dim = text => `\u001b[2m${text}\u001b[22m`;
const visibilityTimeout = (timeout=5000,matcher='toBeVisible') => `Error: ${dim('expect(')}\u001b[31mlocator\u001b[39m${dim(').')}${matcher}${dim('(')}${dim(')')} failed\n\nLocator: getByTestId('register-success-heading')\nExpected: visible\nTimeout: ${timeout}ms\nError: element(s) not found\n\nCall log:\n${dim(`  - Expect "${matcher}" getByTestId('register-success-heading') with timeout ${timeout}ms`)}\n${dim("  - waiting for getByTestId('register-success-heading')")}\n`;
const assertionLine = "    await expect(page.getByTestId('register-success-heading')).toBeVisible();";
const matcherColumn = assertionLine.indexOf('toBeVisible') + 1;
const specLines = (line25, extra={}) => {
  const lines = ["import { test, expect } from '@playwright/test';", "test('transfer', async ({ page }) => {"];
  while (lines.length < 24) lines.push(extra[lines.length + 1] ?? '    // step');
  lines.push(line25, extra[26] ?? '    // step', '});', '');
  return lines.join('\n');
};
const visibility = {kind:'visibility',values:{expected:{type:'boolean',value:true},actual:{type:'boolean',relation:'exact',value:false}}};
const at = (line=25,column=matcherColumn) => ({file:'{project}/test.spec.ts',line,column});
const timeoutProbe = (t,options={}) => probe(t,{correct:true,specText:specLines(assertionLine,options.extra),location:`test.spec.ts:25:${matcherColumn}`,expectedFailure:visibility,...options});
const detected = result => { assert.equal(result.verdict,'DETECTED'); assert.equal(result.failure_attribution,'structured-expected-failure'); assert.equal(result.behavior_proof,true); };
const notDetected = (result, reason) => { assert.equal(result.verdict,'CANNOT_VERIFY'); assert.equal(result.failure_attribution,null); assert.equal(result.behavior_proof,false); if (reason) assert.match(result.error,reason); };

test('Playwright assertion timeout at the anchored location counts as the expected failure (vendure shape)',async t=>{
  detected(await timeoutProbe(t,{errors:[{message:visibilityTimeout(10000),location:at()}]}));
});
test('Playwright assertion timeout inside the anchored quote counts as the expected failure (tududi shape)',async t=>{
  const quote = assertionLine.trim();
  detected(await timeoutProbe(t,{location:undefined,expectedFailure:{...visibility,locator:{assertion:{path:'test.spec.ts',quote}}},errors:[{message:visibilityTimeout(),location:at()}]}));
});
test('pre-1.55 Playwright "Timed out ... waiting for expect" form counts at the anchor',async t=>{
  const message = "Timed out 5000ms waiting for expect(locator).toBeVisible()\n\nLocator: getByTestId('register-success-heading')\nExpected: visible\nReceived: <element(s) not found>\nCall log:\n  - expect.toBeVisible with timeout 5000ms\n  - waiting for getByTestId('register-success-heading')\n";
  detected(await timeoutProbe(t,{errors:[{message,location:at()}]}));
});
test('Playwright toHaveText timeout with received text counts at the anchor',async t=>{
  const line = "    await expect(page.getByTestId('status')).toHaveText('Saved');";
  const message = "Error: expect(locator).toHaveText(expected) failed\n\nLocator: getByTestId('status')\nExpected: \"Saved\"\nReceived: \"Error\"\nTimeout: 5000ms\n\nCall log:\n  - Expect \"toHaveText\" with timeout 5000ms\n";
  detected(await timeoutProbe(t,{specText:specLines(line),location:`test.spec.ts:25:${line.indexOf('toHaveText')+1}`,expectedFailure:{kind:'text',values:{expected:{type:'string',value:'Saved'},actual:{type:'string',relation:'different'}}},errors:[{message,location:at(25,line.indexOf('toHaveText')+1)}]}));
});
test('expect.poll predicate timeout counts at the anchored matcher',async t=>{
  const line = '    await expect.poll(() => fetchStatus()).toBe(200);';
  const message = 'Error: expect(received).toBe(expected) // Object.is equality\n\nExpected: 200\nReceived: 404\n\nCall Log:\n- Timeout 5000ms exceeded while waiting on the predicate\n';
  detected(await timeoutProbe(t,{specText:specLines(line),location:`test.spec.ts:25:${line.indexOf('toBe(')+1}`,expectedFailure:{kind:'assertion',values:{expected:{type:'number',value:200},actual:{type:'number',relation:'different'}}},errors:[{message,location:at(25,line.indexOf('toBe(')+1)}]}));
});
test('assertion timeout at a different line stays unverified',async t=>{
  notDetected(await timeoutProbe(t,{extra:{26:assertionLine},errors:[{message:visibilityTimeout(),location:at(26)}]}),/expected_failure\.locator mismatched/);
});
test('assertion timeout naming another matcher than the anchored source token stays unverified',async t=>{
  notDetected(await timeoutProbe(t,{errors:[{message:visibilityTimeout(5000,'toBeHidden'),location:at()}]}),/not the anchored assertion/);
});
test('assertion timeout without a Playwright matcher header stays unverified',async t=>{
  notDetected(await timeoutProbe(t,{errors:[{message:'Error: something failed\nExpected: visible\nTimeout: 5000ms\nError: element(s) not found\n',location:at()}]}),/not the anchored assertion/);
});
test('test-level timeout status is not admitted as a linked failure',async t=>{
  notDetected(await timeoutProbe(t,{failedStatus:'timedOut',errors:[{message:'Test timeout of 30000ms exceeded.'},{message:visibilityTimeout(),location:at()}]}),/timeout not admitted/);
});
for (const [name,message] of [
  ['test timeout',"Test timeout of 30000ms exceeded."],
  ['beforeEach hook timeout','Test timeout of 30000ms exceeded while running "beforeEach" hook.'],
  ['beforeAll hook failure','"beforeAll" hook timeout of 30000ms exceeded.'],
  ['fixture timeout','Fixture "page" timeout of 1000ms exceeded during setup.'],
  ['webServer startup','Error: Timed out waiting 60000ms from config.webServer.'],
]) test(`${name} beside an anchored assertion timeout stays unverified`,async t=>{
  notDetected(await timeoutProbe(t,{errors:[{message,location:{file:'{project}/test.spec.ts',line:2,column:1}},{message:visibilityTimeout(),location:at()}]}),/setup or timeout failure/);
});
for (const [name,message] of [
  ['navigation timeout','TimeoutError: page.goto: Timeout 30000ms exceeded.\nCall log:\n  - navigating to "http://localhost:3000/", waiting until "load"\n'],
  ['action timeout','Error: locator.click: Timeout 5000ms exceeded.\nCall log:\n  - waiting for getByTestId(\'register-success-heading\')\n'],
  ['hook-wrapped assertion timeout',visibilityTimeout().replace('failed','failed in "beforeEach" hook')],
]) test(`${name} at the anchored location stays unverified`,async t=>{
  notDetected(await timeoutProbe(t,{errors:[{message,location:at()}]}),/setup or timeout failure/);
});
// Cypress retried assertions are AssertionError and were already admitted; command
// timeouts and hook failures must stay unverified at the same anchor.
test('Cypress retried assertion timeout at the anchor counts as the expected failure',async t=>{
  detected(await probe(t,{format:'cypress-json',correct:true,errors:['AssertionError: Timed out retrying after 4000ms: expected transfer but received old\n    at Context.eval (webpack:///./test.spec.ts:25:3)']}));
});
for (const [name,error] of [
  ['command timeout','CypressError: Timed out retrying after 4000ms: expected transfer but received old\n    at Context.eval (webpack:///./test.spec.ts:25:3)'],
  ['before each hook','AssertionError: Timed out retrying after 4000ms: expected transfer but received old\n\nBecause this error occurred during a `before each` hook we are skipping the remaining tests\n    at Context.eval (webpack:///./test.spec.ts:25:3)'],
]) test(`Cypress ${name} at the anchor stays unverified`,async t=>{
  notDetected(await probe(t,{format:'cypress-json',correct:true,errors:[error]}),/setup or timeout failure/);
});
