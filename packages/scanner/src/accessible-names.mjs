// SPDX-License-Identifier: Apache-2.0
// Bounded raw #10c P1 candidates. Dynamic-content collisions and container scope
// require semantic review. Preserve direct page/cy receiver spelling and
// its exclusion of any explicit exact property (including false). Playwright
// names need no literal value; Cypress requires a literal regex name.
// Do not reinterpret Cypress string names as substring matching. The
// Cypress regex slice excludes any leading ^, not only fully anchored regexes.
import {createReceivers} from './receivers.mjs';
import {unwrap, walkMethodCalls, walk, ts} from './source.mjs';
import {demoteToReviewHint} from './review-hints.mjs';
const PW_METHODS = new Set(['getByRole','getByLabel','getByPlaceholder']);
// Defer ambiguous option diagnostics until the receiver has been proven.
function callShape(node,pw){
  if(node.arguments.length<2)
    return {excluded:pw&&node.arguments.length===1&&!ts.isSpreadElement(node.arguments[0])};
  if(node.arguments.length!==2||node.arguments.some(ts.isSpreadElement)){
    return {issue:[node,'accessible-name call signature is outside the direct two-argument slice']};
  }
  const options=unwrap(node.arguments[1]);
  if(!ts.isObjectLiteralExpression(options)){return {issue:[options,'accessible-name options require a direct literal object']};}
  if(options.properties.some(p=>ts.isSpreadAssignment(p)||p.name&&ts.isComputedPropertyName(p.name))){
    return {issue:[options,'spread/computed accessible-name options are unresolved']};
  }
  const properties=name=>options.properties.filter(p=>p.name&&p.name.text===name);
  const names=properties('name'),exact=properties('exact');
  // A shorthand name is its same-named binding; accessors stay unresolved.
  if(names.length>1||exact.length>1||names.some(p=>!ts.isPropertyAssignment(p)&&
      !(ts.isShorthandPropertyAssignment(p)&&!p.objectAssignmentInitializer))||exact.some(p=>!ts.isPropertyAssignment(p))){
    return {issue:[options,'duplicate/accessor accessible-name options are unresolved']};
  }
  if(!names.length)return {};
  // Any explicit literal exact excludes the candidate, whatever the name is.
  if(pw&&exact.length){
    if(![ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword].includes(unwrap(exact[0].initializer).kind))
      return {issue:[exact[0],'dynamic exact option is unresolved']};
    return {excluded:true};
  }
  return {names};
}
export function accessibleNames(bytes, filename, {scope} = {}) {
  const receivers=createReceivers(bytes,filename,{scope}),{source}=receivers;
  const findings=[],diagnostics=[...receivers.diagnostics];
  if(diagnostics.length)return {findings,diagnostics};
  if(!scope)return {findings,diagnostics:[{message:'pinned scope is required for accessible-name provenance'}]};
  function diagnostic(node,message){const start=node.getStart(source);diagnostics.push({start,length:node.end-start,message});}
  // Every literal `name:` value in the file, normalized the way Playwright
  // matches an inexact name (case-insensitive, whitespace collapsed).
  const norm=text=>text.trim().replace(/\s+/g,' ').toLowerCase();
  const literalNames=new Set();
  walk(source,node=>{
    if(ts.isPropertyAssignment(node)&&node.name&&!ts.isComputedPropertyName(node.name)&&node.name.text==='name'){
      const value=unwrap(node.initializer);
      if(ts.isStringLiteral(value)||ts.isNoSubstitutionTemplateLiteral(value))literalNames.add(norm(value.text));
    }
  });
  walkMethodCalls(source, 6, node=>{
    const callee=unwrap(node.expression);
    if(!ts.isPropertyAccessExpression(callee)||callee.questionDotToken)return;
    const receiver=unwrap(callee.expression),method=callee.name.text;
    if(!ts.isIdentifier(receiver))return;
    const pw=receiver.text==='page'&&PW_METHODS.has(method),cy=receiver.text==='cy'&&method==='findByRole';
    if(!pw&&!cy)return;
    // A direct single argument or an explicit boolean exact cannot nominate
    // #10c even on a proven Page. Never infer provenance from this exclusion.
    const shape=callShape(node,pw);
    if(shape.excluded)return;
    const proof=cy?scope.cypressGlobal(filename,receiver):receivers.expression(receiver);
    if(!proof.complete){
      // A literal role and name on the original setup binding can nominate
      // #10c even when a second tab is in use. Keep runtime review explicit,
      // including for multi-word names. Do not consume a second site on a line.
      const name=shape.names?.[0];
      if(pw&&method==='getByRole'&&!node.questionDotToken&&node.expression===callee&&
          name&&ts.isPropertyAssignment(name)&&name.parent.properties.length===1&&
          ts.isStringLiteral(node.arguments[0])&&ts.isStringLiteral(name.initializer)&&
          receivers.pairedRoleHint(receiver)){
        const start=callee.getStart(source),position=source.getLineAndCharacterOfPosition(start);
        if(!findings.some(f=>f.line===position.line+1)){
          findings.push({patternId:'#10c',severity:'P1',disposition:'candidate',origin:'ast',
            file:filename,line:position.line+1,column:position.character+1,start,end:node.end,
            evidence:{kind:'unresolved-page',requirements:['verify-runtime-binding','verify-required-test-outcome']}});
          return;
        }
      }
      diagnostic(receiver,proof.reasons.join('; '));return;
    }
    if(proof.kind!==(cy?'cypress-runtime':'page'))return;
    if(shape.issue){diagnostic(...shape.issue);return;}
    const {names}=shape;
    if(!names)return;
    const start=callee.getStart(source),position=source.getLineAndCharacterOfPosition(start);
    // Playwright matches any string or RegExp name inexactly unless exact is
    // set, so the candidate needs no literal value or specific line layout.
    if(pw){
      if(!findings.some(f=>f.line===position.line+1)){
        findings.push({patternId:'#10c',severity:'P1',disposition:'candidate',
          origin:'ast',file:filename,line:position.line+1,column:position.character+1,start,end:node.end});
        // A literal name of two or more words rarely collides as a substring
        // of another control's name: a P2 review hint, unless another
        // literal name in the file contains it ('Create VPC' and 'Create VPC
        // subnet'). Regex, dynamic and one-word names stay P1 candidates.
        const literal=ts.isPropertyAssignment(names[0])&&unwrap(names[0].initializer);
        const text=literal&&(ts.isStringLiteral(literal)||ts.isNoSubstitutionTemplateLiteral(literal))?norm(literal.text):null;
        if(text&&text.split(' ').length>1&&![...literalNames].some(other=>other!==text&&other.includes(text)))
          demoteToReviewHint(findings.at(-1),'multi-word-name');
      }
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
