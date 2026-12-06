// SPDX-License-Identifier: Apache-2.0
// Cypress assertion statements that can never fail: an uncalled Chai method,
// a .should()/.and() callback that only reads, and a literal Chai subject.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {assertions} from '../src/assertions.mjs';
import {inventory} from '../src/inventory.mjs';
import {createScope} from '../src/scope.mjs';

function withSource(text,callback) {
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'e2e-cypress-silent-'));
  try {
    const file=path.join(root,'example.cy.ts');fs.writeFileSync(file,text);
    const manifest=inventory(root);assert.equal(manifest.complete,true,JSON.stringify(manifest.errors));
    const sources=new Map(manifest.candidates.map(item=>[item.path,fs.readFileSync(item.path)]));
    const scope=createScope({manifest,sources});callback(assertions(sources.get(file),file,{scope}));
  } finally {fs.rmSync(root,{recursive:true,force:true});}
}
const body=text=>`describe('x',()=>{it('x',()=>{\n${text}\n});});\n`;
const hits=result=>result.findings.map(item=>[item.patternId,item.severity,item.disposition,item.line]);

test('an uncalled Chai method or chain word in a Cypress file is a P0 #8c candidate',()=>{
  for(const line of [
    "cy.get('.x').then(($el)=>{expect($el.text()).to.equal;});",
    "cy.get('.x').then(($el)=>{expect($el.text()).to.contain;});",
    "cy.get('.x').then(($el)=>{expect($el.text()).not.to.include;});",
    "cy.get('.x').should(($el)=>{expect($el).to.have;});",
    "cy.get('.x').then(($el)=>{expect($el).to.have.class;});",
    "expect(Cypress.$('.x').length).to.be.above;",
  ]) withSource(body(line),result=>{
    assert.deepEqual(hits(result),[['#8c','P0','candidate',2]],line);
    assert.deepEqual(result.diagnostics,[],line);
  });
});

test('Chai property assertions, called matchers and non-ambient expect are not uncalled matchers',()=>{
  for(const text of [
    body("cy.get('.x').then(($el)=>{expect($el).to.be.visible;});"),
    body("cy.get('@spy').then((spy)=>{expect(spy).to.have.been.called;});"),
    body("cy.get('.x').then(($el)=>{expect($el.hasClass('a')).to.be.true.and.have;});"),
    body("cy.get('.x').then(($el)=>{expect($el.text()).to.equal('Saved');});"),
    body("cy.get('.x').then(($el)=>{expect($el.text()).to.equal('Saved').and.have;});"),
    body("cy.get('.x').then(($el)=>{const check=expect($el.text()).to.equal;check('Saved');});"),
    body("const expect=x=>({to:{equal(){}}});cy.get('.x').then(($el)=>{expect($el.text()).to.equal;});"),
    "import {expect} from 'vitest';\n"+body("cy.get('.x').then(($el)=>{expect($el.text()).to.equal;});"),
  ]) withSource(text,result=>{
    assert.deepEqual(result.findings.filter(item=>item.patternId==='#8c'),[],text);
  });
});

test('a Cypress should/and callback that only reads values is a P0 #8c candidate',()=>{
  for(const line of [
    "cy.get('.x').should(($el)=>{$el.text()==='Saved';});",
    "cy.get('.x').should(($el)=>{return $el.text().trim()==='Saved';});",
    "cy.get('.x').should(($el)=>$el.hasClass('active'));",
    "cy.get('.x').should(function($el){return $el.length>0;});",
    "cy.get('.x').should(()=>{});",
    "cy.get('.x').should('be.visible').and(($el)=>{$el.attr('href').includes('/saved');});",
  ]) withSource(body(line),result=>{
    assert.deepEqual(hits(result).filter(item=>item[0]==='#8c'),[['#8c','P0','candidate',2]],line);
    assert.deepEqual(result.diagnostics,[],line);
  });
});

test('should/and callbacks that assert, throw, capture, call helpers or are async are not inert',()=>{
  for(const line of [
    "cy.get('.x').should(($el)=>{expect($el.text()).to.equal('Saved');});",
    "cy.get('.x').should(($el)=>expect($el).to.have.class('active'));",
    "cy.get('.x').should(($el)=>{if($el.text()!=='Saved') throw new Error('bad');});",
    "cy.get('.x').should(($el)=>{assert.equal($el.text(),'Saved');});",
    "let codes;cy.get('.x').should((c)=>{codes=c;});",
    "cy.get('.x').should(($el)=>{verify($el);});",
    "cy.get('.x').should(($el)=>assertSaved()($el));",
    "cy.get('.x').should(async ($el)=>{$el.text()==='x';});",
    "cy.get('.x').should(($el)=>{$el.text()==='Saved'||(()=>{throw new Error('x');})();});",
    "cy.get('.x').should(($el)=>{$el.each((i,e)=>expect(e).to.be.visible);});",
    "cy.get('.x').should('have.text','Saved');",
    "custom.should(($el)=>{$el.text()==='Saved';});",
  ]) withSource(body(line),result=>{
    assert.deepEqual(result.findings.filter(item=>item.patternId==='#8c'),[],line);
  });
});

test('a literal Chai or cy.wrap subject whose assertion always passes is a P0 #4a candidate',()=>{
  for(const line of [
    "expect(true).to.be.true;",
    "expect(true).not.to.be.false;",
    "expect(1).to.equal(1);",
    "expect('Saved').to.deep.equal('Saved');",
    "cy.wrap(true).should('be.true');",
    "cy.wrap(true).should('eq', true);",
    "cy.wrap('Saved').should('equal', 'Saved');",
  ]) withSource(body(line),result=>{
    assert.deepEqual(hits(result),[['#4a','P0','candidate',2]],line);
    assert.deepEqual(result.diagnostics,[],line);
  });
});

test('literal subjects that can fail and non-literal subjects are not #4a',()=>{
  for(const line of [
    "expect(1).to.equal(2);",
    "expect(false).to.be.true;",
    "cy.wrap(false).should('be.true');",
    "const ok=Cypress.$('.x').length===1;expect(ok).to.be.true;",
    "const n=Cypress.$('.x').length;cy.wrap(n).should('eq', 1);",
    "cy.wrap(true).should('have.length', 1);",
    "expect('Saved').to.have.length(5);",
  ]) withSource(body(line),result=>{
    assert.deepEqual(result.findings.filter(item=>item.patternId==='#4a'),[],line);
  });
});

test('a literal subject outside any it/test or hook callback is not #4a',()=>{
  for(const text of [
    "cy.wrap(true).should('be.true');\n",
    "expect(true).to.be.true;\n",
    "describe('x',()=>{\nexpect(1).to.equal(1);\n});\n",
    "function typeCheck(){\ncy.wrap('a').should('equal','a');\n}\n",
  ]) withSource(text,result=>{
    assert.deepEqual(result.findings.filter(item=>item.patternId==='#4a'),[],text);
  });
  withSource("it.only('x',()=>{\ncy.wrap(true).should('be.true');\n});\n",result=>{
    assert.deepEqual(hits(result).filter(item=>item[0]==='#4a'),[['#4a','P0','candidate',2]]);
  });
  withSource("beforeEach(function(){\nexpect(true).to.be.true;\n});\n",result=>{
    assert.deepEqual(hits(result).filter(item=>item[0]==='#4a'),[['#4a','P0','candidate',2]]);
  });
});

test('the same shapes outside a Cypress file are not reported',()=>{
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'e2e-cypress-silent-pw-'));
  try {
    const file=path.join(root,'example.spec.ts');
    fs.writeFileSync(file,"import {test,expect} from '@playwright/test';\ntest('x',async()=>{\nexpect(true).to.be.true;\n});\n");
    const manifest=inventory(root);const sources=new Map(manifest.candidates.map(item=>[item.path,fs.readFileSync(item.path)]));
    const result=assertions(sources.get(file),file,{scope:createScope({manifest,sources})});
    assert.deepEqual(result.findings.filter(item=>['#4a','#8c'].includes(item.patternId)),[]);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
