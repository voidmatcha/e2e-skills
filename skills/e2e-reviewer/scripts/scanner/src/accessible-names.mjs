// SPDX-License-Identifier: Apache-2.0
// Bounded raw #10c P1 candidates. Dynamic-content collisions and container scope
// require semantic review. Preserve direct page/cy receiver spelling and
// its exclusion of any explicit exact property (including false). Playwright
// names need no literal value; Cypress requires a literal regex name.
// Do not reinterpret Cypress string names as substring matching. The
// Cypress regex slice excludes any leading ^, not only fully anchored regexes.
import {createReceivers} from './receivers.mjs';
import {unwrap, walk, ts} from './source.mjs';
const PW_METHODS = new Set(['getByRole','getByLabel','getByPlaceholder']);
export function accessibleNames(bytes, filename, {scope} = {}) {
  const receivers=createReceivers(bytes,filename,{scope}),{source}=receivers;
  const findings=[],diagnostics=[...receivers.diagnostics];
  if(diagnostics.length)return {findings,diagnostics};
  if(!scope)return {findings,diagnostics:[{message:'pinned scope is required for accessible-name provenance'}]};
  function diagnostic(node,message){const start=node.getStart(source);diagnostics.push({start,length:node.end-start,message});}
  walk(source,node=>{
    if(!ts.isCallExpression(node)||node.questionDotToken)return;
    const callee=unwrap(node.expression);
    if(!ts.isPropertyAccessExpression(callee)||callee.questionDotToken)return;
    const receiver=unwrap(callee.expression),method=callee.name.text;
    if(!ts.isIdentifier(receiver))return;
    const pw=receiver.text==='page'&&PW_METHODS.has(method),cy=receiver.text==='cy'&&method==='findByRole';
    if(!pw&&!cy)return;
    const proof=cy?scope.cypressGlobal(filename,receiver):receivers.expression(receiver);
    if(!proof.complete){diagnostic(receiver,proof.reasons.join('; '));return;}
    if(proof.kind!==(cy?'cypress-runtime':'page'))return;
    if(node.arguments.length<2)return;
    if(node.arguments.length!==2||node.arguments.some(ts.isSpreadElement)){
      diagnostic(node,'accessible-name call signature is outside the direct two-argument slice');return;
    }
    const options=unwrap(node.arguments[1]);
    if(!ts.isObjectLiteralExpression(options)){diagnostic(options,'accessible-name options require a direct literal object');return;}
    if(options.properties.some(p=>ts.isSpreadAssignment(p)||p.name&&ts.isComputedPropertyName(p.name))){
      diagnostic(options,'spread/computed accessible-name options are unresolved');return;
    }
    const properties=name=>options.properties.filter(p=>p.name&&p.name.text===name);
    const names=properties('name'),exact=properties('exact');
    // A shorthand name is its same-named binding; accessors stay unresolved.
    if(names.length>1||exact.length>1||names.some(p=>!ts.isPropertyAssignment(p)&&
        !(ts.isShorthandPropertyAssignment(p)&&!p.objectAssignmentInitializer))||exact.some(p=>!ts.isPropertyAssignment(p))){
      diagnostic(options,'duplicate/accessor accessible-name options are unresolved');return;
    }
    if(!names.length)return;
    // Any explicit literal exact excludes the candidate, whatever the name is.
    if(pw&&exact.length){
      if(![ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword].includes(unwrap(exact[0].initializer).kind))
        diagnostic(exact[0],'dynamic exact option is unresolved');
      return;
    }
    const start=callee.getStart(source),position=source.getLineAndCharacterOfPosition(start);
    // Playwright matches any string or RegExp name inexactly unless exact is
    // set, so the candidate needs no literal value or specific line layout.
    if(pw){
      if(!findings.some(f=>f.line===position.line+1))findings.push({patternId:'#10c',severity:'P1',disposition:'candidate',
        origin:'ast',file:filename,line:position.line+1,column:position.character+1,start,end:node.end});
      return;
    }
    const name=ts.isShorthandPropertyAssignment(names[0])?names[0].name:unwrap(names[0].initializer);
    if(!ts.isStringLiteral(name)&&!ts.isRegularExpressionLiteral(name)){
      diagnostic(name,'dynamic accessible name is outside the literal-name slice');return;
    }
    // Cypress Testing Library string names are exact; only regexes nominate.
    if(!ts.isRegularExpressionLiteral(name))return;
    // Preserve the anchored-regex exclusion independently of call formatting.
    if(name.text.startsWith('/^'))return;
    if(!findings.some(f=>f.line===position.line+1))findings.push({patternId:'#10c',severity:'P1',disposition:'candidate',
      origin:'ast',file:filename,line:position.line+1,column:position.character+1,start,end:node.end});
  });
  return {findings,diagnostics};
}
