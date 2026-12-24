// SPDX-License-Identifier: Apache-2.0
// Bounded raw #5b force-option slice. Caller owns suppression and accounting.
import { arithmeticValue, member, unwrap, ts, walkMethodCalls } from './source.mjs';
import { createReceivers } from './receivers.mjs';
import { createCypressChains } from './cypress-chain-aliases.mjs';

const OPTIONS = new Map(Object.entries({click:0,dblclick:0,tap:0,fill:1,clear:0,type:1,press:1,
  pressSequentially:1,check:0,uncheck:0,setChecked:1,selectOption:1,setInputFiles:1,
  hover:0,focus:0,dragTo:1,drop:1,dispatchEvent:2,scrollIntoViewIfNeeded:0,selectText:0}));
const CYPRESS_REQUIRED = new Map(Object.entries({click:0,dblclick:0,type:1,press:1,clear:0,
  check:0,uncheck:0,focus:0}));

// Page takes an extra selector before the Locator arguments. When
// neither possible options slot can carry force, the receiver's identity
// cannot affect #5b. A spread may change both positions.
function excludesForce(argument) {
  if (!argument) return true;
  const value = unwrap(argument);
  if (ts.isStringLiteral(value) || ts.isNumericLiteral(value) || arithmeticValue(value)) return true;
  return ts.isObjectLiteralExpression(value) && value.properties.every(item =>
    ts.isPropertyAssignment(item) && (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) &&
    item.name.text !== 'force' && item.name.text !== '__proto__');
}

export function actions(bytes, filename, {scope} = {}) {
  const receivers = createReceivers(bytes, filename, {scope});
  if (receivers.diagnostics.length) return {findings:[],diagnostics:receivers.diagnostics};
  if (!scope) return {findings:[],diagnostics:[{message:'pinned project scope is required for action provenance'}]};
  const {source}=receivers;
  const findings=[], diagnostics=[];
  function diagnostic(node, message) {
    const start=node.getStart(source);
    diagnostics.push({start,length:node.end-start,message});
  }
  const chains = createCypressChains({ source, checker: receivers.checker, scope, filename });
  walkMethodCalls(source, 7, node=>{
    const method=member(node.expression);
    if (!method || !ts.isPropertyAccessExpression(node.expression) || node.expression.questionDotToken || !OPTIONS.has(method.name)) return;
    // No arguments can contain a force option, regardless of receiver provenance.
    if (!node.arguments.length) return;
    let options;
    const cypress=CYPRESS_REQUIRED.has(method.name) ? chains.expression(method.object) : null;
    if (cypress && !cypress.complete) {diagnostic(node,cypress.reasons.join('; '));return;}
    if (cypress?.kind==='cypress-runtime') {
      if (node.arguments.length<=CYPRESS_REQUIRED.get(method.name)) return;
      options=node.arguments.at(-1);
    } else {
      const first = OPTIONS.get(method.name);
      if (!node.arguments.some(ts.isSpreadElement) && excludesForce(node.arguments[first]) &&
          excludesForce(node.arguments[first + 1]) &&
          (!CYPRESS_REQUIRED.has(method.name) || node.arguments.length <= CYPRESS_REQUIRED.get(method.name) ||
           excludesForce(node.arguments.at(-1)))) return;
      const receiver=receivers.expression(method.object);
      if (!receiver.complete) {diagnostic(node,receiver.reasons.join('; '));return;}
      if (!['page','locator'].includes(receiver.kind)) return;
      const index=OPTIONS.get(method.name)+Number(receiver.kind==='page');
      options=node.arguments[index];
      if (!options) return;
    }
    options=unwrap(options);
    if (!ts.isObjectLiteralExpression(options)) {
      // Cypress positional coordinates/values are ordinary arguments. A
      // variable in the options position remains unresolved rather than clean.
      if (ts.isStringLiteral(options) || ts.isNumericLiteral(options)) return;
      diagnostic(options,'force option requires a literal options object');return;
    }
    const entries=options.properties.filter(property=>ts.isPropertyAssignment(property) &&
      (ts.isIdentifier(property.name)||ts.isStringLiteral(property.name)) && property.name.text==='force');
    if (options.properties.some(ts.isSpreadAssignment) || entries.length>1) {
      diagnostic(options,'spread or duplicate force prevents proven action options');return;
    }
    if (!entries.length) return;
    const entry=entries[0], value=unwrap(entry.initializer);
    if (value.kind===ts.SyntaxKind.FalseKeyword) return;
    if (value.kind!==ts.SyntaxKind.TrueKeyword) {
      diagnostic(value,'dynamic force option is outside the literal-true slice');return;
    }
    const start=entry.name.getStart(source), position=source.getLineAndCharacterOfPosition(start);
    // Legacy reports a location per physical force-property line.
    if (!findings.some(finding=>finding.line===position.line+1)) findings.push({patternId:'#5b',severity:'P1',
      disposition:'confirmed',origin:'ast',file:filename,line:position.line+1,column:position.character+1,start,end:entry.end});
  });
  return {findings,diagnostics:[...new Map(diagnostics.map(item=>[JSON.stringify([item.start,item.length,item.message]),item])).values()]};
}
