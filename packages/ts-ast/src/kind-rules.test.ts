import { expect, it } from 'vitest';
import { findMatches, matchPattern, parseCode, rewriteCode } from './index.js';

// ast-grep 0.45.3 JavaScript/TypeScript kind rule vocabulary.
it.each(['typescript', 'tsx', 'javascript', 'jsx'])('matches upstream function kinds in %s', language => {
  const tree = parseCode('function plain() { f(a); } async function task() {} function* gen() {} f(b);', language);
  expect(findMatches(tree, { kind: 'function_declaration' }).map(m => m.node.text)).toEqual([
    'function plain() { f(a); }', 'async function task() {}'
  ]);
  expect(findMatches(tree, { kind: 'generator_function_declaration' }).map(m => m.node.text)).toEqual(['function* gen() {}']);
  expect(findMatches(tree, { kind: 'FunctionDeclaration' })).toHaveLength(3);
  const rule = { all: [{ pattern: 'f($X)' }, { inside: { kind: 'function_declaration', stopBy: 'end' as const } }] };
  const matches = findMatches(tree, rule);
  expect(matches.map(m => m.captures.X!.text)).toEqual(['a']);
  expect(matchPattern(matches[0]!.node, rule)?.captures.X!.text).toBe('a');
  expect(rewriteCode(tree, rule, 'g($X)')).toBe('function plain() { g(a); } async function task() {} function* gen() {} f(b);');
  expect(findMatches(tree, { kind: 'Function_Declaration' })).toEqual([]);
});

it.each<[string, string, string[]]>([
  ['function_expression', 'const x = function() {}; const y = function*() {};', ['function() {}']],
  ['generator_function', 'const x = function() {}; const y = function*() {};', ['function*() {}']],
  ['arrow_function', 'const f = x => x;', ['x => x']],
  ['call_expression', 'f(a); new F(b);', ['f(a)']],
  ['new_expression', 'f(a); new F(b);', ['new F(b)']],
  ['statement_block', 'function f() { g(); }', ['{ g(); }']],
  ['formal_parameters', 'function f(a, b) { g(a); } const single = x => x; const grouped = (y) => y;', ['(a, b)', '(y)']],
  ['arguments', 'function f(a, b) { g(a); }', ['(a)']],
  ['expression_statement', 'f(a);', ['f(a);']],
  ['return_statement', 'function f() { return 1; }', ['return 1;']],
  ['lexical_declaration', 'let a = 1; const b = 2; var c = 3;', ['let a = 1;', 'const b = 2;']],
  ['variable_declaration', 'let a = 1; const b = 2; var c = 3;', ['var c = 3;']]
])('matches %s without conflating neighboring syntax', (kind, source, expected) => {
  expect(findMatches(parseCode(source, 'ts'), { kind }).map(m => m.node.text)).toEqual(expected);
});
