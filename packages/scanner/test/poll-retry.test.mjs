// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {createScope} from '../src/scope.mjs';
import {catchHandlers} from '../src/catch-handlers.mjs';
function scan(text) {
 const filename='/suite/retry.spec.ts';
 const bytes=Buffer.from("import {test,expect} from '@playwright/test';\n"+text);
 const manifest={schema:'node-candidate-inventory-v1',complete:true,errors:[],root:{canonical:'/suite',kind:'directory'},candidates:[{path:filename,identity:{size:String(bytes.length),sha256:createHash('sha256').update(bytes).digest('hex')}}]};
 return catchHandlers(bytes,filename,{scope:createScope({manifest,sources:new Map([[filename,bytes]])})});
}
const sample=`import * as fs from 'fs';
async function waitForRebuild(previousMtime:number,timeoutMs=10000):Promise<void>{
 const start=Date.now();
 while(Date.now()-start<timeoutMs){
  try {const stat=fs.statSync(PATH);if(stat.mtimeMs>previousMtime)return;} catch {}
  await new Promise(r=>setTimeout(r,250));
 }
 throw new Error('timeout');
}`;
test('filesystem retry fails on exhaustion and succeeds only after a stat comparison',()=>{
 assert.deepEqual(scan(sample),{findings:[],diagnostics:[]});
 assert.deepEqual(scan(sample.replace("import * as fs from 'fs'", "import fs from 'node:fs'")),{findings:[],diagnostics:[]});
});
for(const [name,code] of [
 ['fallthrough',sample.replace("throw new Error('timeout');",'')],
 ['returns on exhaustion',sample.replace("throw new Error('timeout');",'return;')],
 ['other operation',sample.replace('fs.statSync(PATH)','probe()')],
 ['foreign fs',sample.replace("from 'fs'", "from 'custom-fs'")],
 ['escaped fs',sample.replace('const start=', 'const alias=fs; alias.statSync=other; const start=')],
 ['patched fs',sample.replace('const start=', 'fs.statSync=other; const start=')],
 ['other assertion',sample.replace('if(stat.mtimeMs','expect(stat).toBeTruthy(); if(stat.mtimeMs')],
 ['valued catch',sample.replace('catch {}','catch {return;}')],
 ['extra return',sample.replace('await new Promise','if(done)return; await new Promise')],
 ['shadow timer',sample.replace('const start=', 'const setTimeout=custom;const start=')],
 ['shadow promise',sample.replace('const start=', 'const Promise=custom;const start=')],
 ['extra predicate call',sample.replace('>previousMtime','>probe()')],
]) test(name+' retains uncertainty',()=>assert.ok(scan(code).diagnostics.length));
