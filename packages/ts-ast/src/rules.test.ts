import { expect, it } from 'vitest';
import { findMatches, parseCode, type Pattern } from './index.js';

// ast-grep 0.45.3 rule contract; kind names follow this engine's Lezer AST.
const texts = (source: string, rule: unknown) =>
  findMatches(parseCode(source), rule as Pattern).map(match => match.node.text);
it('selects contextual patterns and honors signature strictness', () => {
  expect(texts('const a = 1; const b = 2;', {
    pattern: { context: 'const x = 0;', selector: 'Number', strictness: 'signature' }
  })).toEqual(['1', '2']);
  expect(texts('f(a); g(a);', {pattern: {context: 'f($X)', strictness: 'smart'}})).toEqual(['f(a)']);
});
it('matches indexed siblings and exact ranges', () => {
  expect(texts('f(a, b, c)', {kind: 'VariableName', nthChild: 2})).toEqual(['b']);
  expect(texts('f(a, b, c)', {kind: 'VariableName', nthChild: {position: 'odd', reverse: true}})).toEqual(['a', 'c']);
  expect(texts('f(a); f(b);', {pattern: 'f($X)', range: {start: {line: 0, column: 6}, end: {line: 0, column: 10}}})).toEqual(['f(b)']);
});
it('bounds relational traversal with stopBy', () => {
  expect(texts('function f() { if (a) { g(); } }', {
    pattern: 'g()', inside: {kind: 'FunctionDeclaration', stopBy: 'neighbor'}
  })).toEqual([]);
  expect(texts('function f() { if (a) { g(); } }', {
    pattern: 'g()', inside: {kind: 'FunctionDeclaration', stopBy: 'end'}
  })).toEqual(['g()']);
});
it('filters siblings before counting and compares Unicode character ranges', () => {
  expect(texts('f(a, 1, b, 2)', {kind: 'Number', nthChild: {position: 2, ofRule: {kind: 'Number'}}})).toEqual(['2']);
  expect(texts('f("é", b)', {kind: 'VariableName', range: {start: {line: 0, column: 7}, end: {line: 0, column: 8}}})).toEqual(['b']);
});
it('selects fields and stops before searching beyond a boundary', () => {
  expect(texts('f(a); a(f);', {kind: 'CallExpression', has: {pattern: 'f', field: 'function', stopBy: 'neighbor'}})).toEqual(['f(a)']);
  expect(texts('function f() { if (a) { g(); } h(); }', {pattern: 'g()', inside: {kind: 'FunctionDeclaration', stopBy: {kind: 'IfStatement'}}})).toEqual([]);
});
it('selects contextual wrapper nodes and resolves utilities with captures', () => {
  expect(texts('f(a); g(a);', {pattern: {context: 'f($X);', selector: 'ExpressionStatement'}})).toEqual(['f(a);']);
  const matches = findMatches(parseCode('f(a); g(a);'), {matches: 'call'}, {call: {pattern: 'f($X)'}});
  expect(matches.map(m => m.captures.X?.text)).toEqual(['a']);
  expect(() => findMatches(parseCode(''), {matches: 'loop'}, {loop: {matches: 'loop'}})).toThrow('Cyclic utility');
});
it('restricts descendant traversal to the selected field subtree', () => {
  expect(texts('f(a); a(f);', {kind: 'CallExpression', has: {pattern: 'a', field: 'arguments', stopBy: 'end'}})).toEqual(['f(a)']);
});
it('preserves native grammar fields for portable Tree-sitter languages', () => {
  const tree = parseCode('f(a)\na(f)', 'python');
  expect(findMatches(tree, {kind: 'call', has: {pattern: 'f', field: 'function'}}).map(m => m.node.text)).toEqual(['f(a)']);
  expect(findMatches(tree, {kind: 'identifier', inside: {kind: 'call', field: 'function'}}).map(m => m.node.text)).toEqual(['f', 'a']);
});
