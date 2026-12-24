// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { isWritten, propertyWriteNames, sourceModel, ts } from '../src/source.mjs';

function parse(text) {
  const model = sourceModel(Buffer.from(text), '/pinned/mutation.ts');
  assert.deepEqual(model.diagnostics, []);
  return model;
}
function identifiers(source, name) {
  const found = [];
  (function visit(node) {
    if (ts.isIdentifier(node) && node.text === name) found.push(node);
    ts.forEachChild(node, visit);
  })(source);
  return found;
}
// Answers for the binding declared by the nth identifier spelled `name`.
function facts(text, name, nth = 0) {
  const { source, checker } = parse(text);
  const symbol = checker.getSymbolAtLocation(identifiers(source, name)[nth]);
  assert.ok(symbol, name);
  const names = propertyWriteNames(source, checker, symbol);
  return {
    binding: isWritten(source, checker, symbol),
    any: isWritten(source, checker, symbol, { properties: true }),
    property: isWritten(source, checker, symbol, { properties: true, propertyOnly: true }),
    names: names && [...names],
  };
}

test('a direct reassignment is a binding write and never a property write', () => {
  assert.deepEqual(facts('let a = {}; a = {};', 'a'), { binding: true, any: true, property: false, names: null });
  assert.deepEqual(facts('let a = 0; a += 1;', 'a'), { binding: true, any: true, property: false, names: null });
  assert.deepEqual(facts('let a = 0; a++;', 'a'), { binding: true, any: true, property: false, names: null });
  assert.deepEqual(facts('const a = {};', 'a'), { binding: false, any: false, property: false, names: [] });
});

test('propertyOnly reports property writes only, and nothing without properties', () => {
  const { source, checker } = parse('let a = {}; a = {}; const b = {}; b.x = 1;');
  const a = checker.getSymbolAtLocation(identifiers(source, 'a')[0]);
  const b = checker.getSymbolAtLocation(identifiers(source, 'b')[0]);
  assert.equal(isWritten(source, checker, a, { propertyOnly: true }), false);
  assert.equal(isWritten(source, checker, b, { propertyOnly: true }), false);
  assert.equal(isWritten(source, checker, a, { properties: true, propertyOnly: true }), false);
  assert.equal(isWritten(source, checker, b, { properties: true, propertyOnly: true }), true);
  assert.equal(isWritten(source, checker, b), false);
});

test('plain named assignments list their names; any other property write does not', () => {
  assert.deepEqual(facts('const a = {}; a.x = 1; a.y = 2; a.x = 3;', 'a'), { binding: false, any: true, property: true, names: ['x', 'y'] });
  for (const write of ['a.x += 1;', "a['x'] = 1;", 'a.x.y = 1;', 'a.x++;', 'delete a.x;',
    'Object.assign(a, { x: 1 });', "Reflect.set(a, 'x', 1);", "Object.defineProperty(a, 'x', {});", 'for (a.x of list) {}']) {
    assert.deepEqual(facts(`const list = []; const a = { x: 0 }; a.z = 1; ${write}`, 'a'),
      { binding: false, any: true, property: true, names: null }, write);
  }
});

test('delete on the binding itself is a write only when property sites are included', () => {
  assert.deepEqual(facts('var a = {}; delete a;', 'a'), { binding: false, any: true, property: false, names: null });
});

test('shorthand and pattern assignments write the binding they name', () => {
  assert.deepEqual(facts('let a; ({ a } = record);', 'a'), { binding: true, any: true, property: false, names: null });
  assert.deepEqual(facts('let a; ({ key: a } = record);', 'a'), { binding: true, any: true, property: false, names: null });
  assert.deepEqual(facts('let a, b; [a, b = 1] = list;', 'b'), { binding: true, any: true, property: false, names: null });
  assert.deepEqual(facts('let a; ({ ...a } = record);', 'a'), { binding: true, any: true, property: false, names: null });
  assert.deepEqual(facts('let a; for (a in record) {}', 'a'), { binding: true, any: true, property: false, names: null });
  // A shorthand value inside a mutated literal stays a conservative write.
  assert.deepEqual(facts('const a = {}; Object.assign({ a }, extra);', 'a'), { binding: false, any: true, property: false, names: null });
});

test('aliases share property writes in both directions, through chains and cycles', () => {
  const cyclic = 'const a = {}; let b = a; let c = b; b = c; c = a; c.x = 1;';
  assert.deepEqual(facts(cyclic, 'a'), { binding: false, any: true, property: true, names: null });
  assert.deepEqual(facts(cyclic, 'b'), { binding: true, any: true, property: true, names: null });
  assert.deepEqual(facts(cyclic, 'c'), { binding: true, any: true, property: true, names: null });
  const chain = 'const a = { inner: {} }; const { inner } = a; const deep = inner.value; deep.x = 1; const other = {};';
  assert.equal(facts(chain, 'a').property, true);
  assert.deepEqual(facts(chain, 'other'), { binding: false, any: false, property: false, names: [] });
  // An alias writing the same plain name still hides which object changed.
  assert.deepEqual(facts('const a = {}; const b = a; a.x = 1; b.x = 2;', 'a').names, null);
  assert.deepEqual(facts('const a = {}; const b = {}; a.x = 1; b.x = 2;', 'a').names, ['x']);
});

test('rebinding an alias alone does not write the original binding', () => {
  const text = 'const a = {}; let b = a; b = {};';
  assert.deepEqual(facts(text, 'a'), { binding: false, any: false, property: false, names: [] });
  assert.deepEqual(facts(text, 'b'), { binding: true, any: true, property: false, names: null });
});

test('a write inside a closure counts wherever it may run', () => {
  const text = 'const a = {}; function later() { a.x = 1; } const alias = a; const run = () => { alias.y = 2; }; let n = 0; const bump = () => { n++; };';
  assert.deepEqual(facts(text, 'a'), { binding: false, any: true, property: true, names: null });
  assert.deepEqual(facts(text, 'n'), { binding: true, any: true, property: false, names: null });
  assert.deepEqual(facts('const a = {}; function later() { a.x = 1; }', 'a').names, ['x']);
});

test('binding identity decides, not spelling', () => {
  const text = 'const a = {}; function inner(a) { a.x = 1; a = null; }';
  assert.deepEqual(facts(text, 'a', 0), { binding: false, any: false, property: false, names: [] });
  assert.deepEqual(facts(text, 'a', 1), { binding: true, any: true, property: true, names: null });
});

test('an unresolved name matches only a query for an unresolved symbol', () => {
  const { source, checker } = parse('missing = 1; absent.x = 2; const a = {};');
  const a = checker.getSymbolAtLocation(identifiers(source, 'a')[0]);
  assert.equal(checker.getSymbolAtLocation(identifiers(source, 'missing')[0]), undefined);
  assert.equal(isWritten(source, checker, undefined), true);
  assert.equal(isWritten(source, checker, undefined, { properties: true, propertyOnly: true }), true);
  assert.equal(isWritten(source, checker, a, { properties: true }), false);
});

test('facts resolved through one checker never answer for another', () => {
  const options = { noLib: true, noResolve: true, allowJs: true, checkJs: false,
    target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext };
  const cases = [
    ['arguments', 'export function f() { const alias = arguments; alias[0] = 1; return arguments; }'],
    ['globalThis', 'export {}; const alias = globalThis; alias.x = 1;'],
    ['undefined', 'export {}; const alias = undefined; alias.x = 1;'],
    ['base', 'export {}; const base = {}; const alias = base; alias.x = 1;'],
  ];
  for (const [name, text] of cases) {
    const file = '/pinned/shared.ts';
    const source = ts.createSourceFile(file, text, options.target, true);
    const checker = () => ts.createProgram([file], options, {
      getSourceFile: item => item === file ? source : undefined, getDefaultLibFileName: () => '',
      writeFile: () => { throw new Error('read-only host'); }, getCurrentDirectory: () => '/pinned',
      getDirectories: () => [], getCanonicalFileName: item => item, useCaseSensitiveFileNames: () => true,
      getNewLine: () => '\n', fileExists: item => item === file, readFile: item => item === file ? text : undefined,
    }).getTypeChecker();
    const node = identifiers(source, name)[0];
    for (const current of [checker(), checker(), checker()]) {
      const symbol = current.getSymbolAtLocation(node);
      assert.ok(symbol, name);
      assert.equal(isWritten(source, current, symbol, { properties: true }), true, name);
      assert.equal(isWritten(source, current, symbol, { properties: true, propertyOnly: true }), true, name);
      assert.equal(propertyWriteNames(source, current, symbol), null, name);
    }
  }
});
