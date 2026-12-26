import { expect, it } from 'vitest';
import { findMatches, parseCode, type Rule } from './index.js';

// Contract: ast-grep 0.45.3 relational_rule.rs and stop_by.rs.
const cases: [keyof Rule, string, Rule, Rule, string, string][] = [
  ['inside', 'function outer() { var a = 1; }', { kind: 'variable_declaration' }, { kind: 'function_declaration' }, 'var a = 1;', 'statement_block'],
  ['has', 'function outer() { var a = 1; }', { kind: 'function_declaration' }, { kind: 'variable_declaration' }, 'function outer() { var a = 1; }', 'statement_block'],
  ['follows', 'var a = 1; let middle = 2; var b = 3;', { pattern: 'var b = 3' }, { pattern: 'var a = 1' }, 'var b = 3;', 'lexical_declaration'],
  ['precedes', 'var a = 1; let middle = 2; var b = 3;', { pattern: 'var a = 1' }, { pattern: 'var b = 3' }, 'var a = 1;', 'lexical_declaration']
];
it.each(cases)('%s defaults to neighbors and respects inclusive stop rules', (relation, source, target, relative, text, boundary) => {
  const tree = parseCode(source, 'ts');
  expect(findMatches(tree, { ...target, [relation]: relative })).toHaveLength(0);
  expect(findMatches(tree, { ...target, [relation]: { ...relative, stopBy: 'neighbor' } })).toHaveLength(0);
  expect(findMatches(tree, { ...target, [relation]: { ...relative, stopBy: 'end' } }).map(m => m.node.text)).toEqual([text]);
  expect(findMatches(tree, { ...target, [relation]: { ...relative, stopBy: { kind: boundary } } })).toHaveLength(0);
  expect(findMatches(tree, { ...target, [relation]: { ...relative, stopBy: relative } }).map(m => m.node.text)).toEqual([text]);
});

it.each<[string, Rule, string[]]>([
  ['function outer() { var a = 1; }', { kind: 'statement_block', inside: { kind: 'function_declaration' } }, ['{ var a = 1; }']],
  ['function outer() { var a = 1; }', { kind: 'statement_block', has: { kind: 'variable_declaration' } }, ['{ var a = 1; }']],
  ['var a = 1; var b = 2;', { pattern: 'var b = 2', follows: { pattern: 'var a = 1' } }, ['var b = 2;']],
  ['var a = 1; var b = 2;', { pattern: 'var a = 1', precedes: { pattern: 'var b = 2' } }, ['var a = 1;']],
  ['before(); target();', { pattern: 'target()', follows: { pattern: 'before()' } }, []],
  ['target(); after();', { pattern: 'target()', precedes: { pattern: 'after()' } }, []],
  ['var a = 1; /* boundary */ var b = 2;', { pattern: 'var b = 2', follows: { pattern: 'var a = 1' } }, []],
  ['f(a, b)', { pattern: 'b', follows: { pattern: 'a' } }, []]
])('checks immediate syntax nodes in %s', (source, rule, expected) => {
  expect(findMatches(parseCode(source, 'ts'), rule).map(m => m.node.text)).toEqual(expected);
});

it('prunes only the stopped descendant branch and retains captures from the match', () => {
  const rule: Rule = { kind: 'function_declaration', regex: '^function outer', has: {
    pattern: 'var a = $VALUE', stopBy: { kind: 'function_declaration' }
  } };
  const tree = parseCode('function outer() { function inner() { var a = hidden; } var a = visible; }', 'ts');
  expect(findMatches(tree, rule).map(m => m.captures.VALUE!.text)).toEqual(['visible']);
  expect(findMatches(parseCode('function outer() { function inner() { var a = hidden; } }', 'ts'), rule)).toHaveLength(0);
});

it('includes descendant boundary nodes and does not bind captures from stop rules', () => {
  const tree = parseCode('function outer() { function inner() {} }', 'ts');
  const matches = findMatches(tree, { pattern: 'function outer() { $$$ }', has: {
    pattern: 'function $NAME() { $$$ }', stopBy: { pattern: 'function $STOP() { $$$ }' }
  } });
  expect(matches.map(m => Object.keys(m.captures))).toEqual([['NAME']]);
  expect(matches[0]!.captures.NAME!.text).toBe('inner');
});

it('retains only successful relation paths alongside user captures', () => {
  const tree = parseCode('function f(){before(a);target(x);after(b);}', 'ts');
  const statement = (context: string): Rule => ({ pattern: { context, selector: 'expression_statement' } });
  const inside: Rule = { inside: { kind: 'function_declaration', stopBy: 'end' } };
  const follows: Rule = { follows: { ...statement('before($Y);'), stopBy: 'end' } };
  const rule: Rule = { ...statement('target($X);'), any: [
    { all: [inside, { regex: 'never' }] }, follows
  ] };
  const [match] = findMatches(tree, rule);
  expect(match!.node.text).toBe('target(x);');
  expect(match!.secondary?.map(n => n.text)).toEqual(['before(a);']);
  expect(Object.keys(match!.captures)).toEqual(['X', 'Y']);
  expect(match!.captures.X!.text).toBe('x');
  expect(match!.captures.Y!.text).toBe('a');
  const [composed] = findMatches(tree, { ...statement('target($X);'), all: [inside, follows] });
  expect(composed!.secondary?.map(n => n.text)).toEqual([tree.source, 'before(a);']);
});
