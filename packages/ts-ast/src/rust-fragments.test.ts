import { expect, it } from 'vitest';
import { findMatches, parseCode, rewriteCode } from './index.js';

// Match spans recorded with ast-grep 0.45.3.
const source = 'fn main() { foo(old); let a = 1; let b = "text"; let c = old + 1; let d = &old; let e = old.field; let f = true; let g = Some(old); }\n';
it.each<[string, [number, number][]]>([
  ['old', [[16, 19], [57, 60], [75, 78], [88, 91], [126, 129]]],
  ['other', []],
  ['1', [[30, 31], [63, 64]]],
  ['true', [[107, 111]]],
  ['old + 1', [[57, 64]]],
  ['&old', [[74, 78]]],
  ['"text"', [[41, 47]]],
  ['foo(old)', [[12, 20]]],
  ['old.field', [[88, 97]]],
  ['Some(old)', [[121, 130]]]
])('matches the Rust fragment %s at its original byte spans', (pattern, ranges) => {
  expect(findMatches(parseCode(source, 'rust'), pattern).map(match => match.node.range)).toEqual(ranges);
});

it('preserves Rust captures, contextual selectors and expression rewrites', () => {
  const tree = parseCode('// π🙂\nfn main() { foo(old); foo(other); }', 'rust');
  const rule = { pattern: 'foo($X)', has: { pattern: 'old', stopBy: 'end' as const } };
  const matches = findMatches(tree, rule);
  expect(matches.map(match => [match.node.text, match.node.range, match.captures.X!.range])).toEqual([
    ['foo(old)', [22, 30], [26, 29]]
  ]);
  expect(rewriteCode(tree, rule, 'bar($X)')).toBe('// π🙂\nfn main() { bar(old); foo(other); }');
  expect(findMatches(tree, { pattern: { context: 'fn f() { foo($X); }', selector: 'call_expression' } })
    .map(match => match.node.text)).toEqual(['foo(old)', 'foo(other)']);
  expect(findMatches(tree, '$X').some(match => match.captures.X?.text === 'old')).toBe(true);
});

it.each(['foo(', 'old +', 'old other', '&'])('rejects malformed Rust fragment %s', pattern => {
  expect(() => findMatches(parseCode(source, 'rust'), pattern)).toThrow('Invalid rust pattern');
});

it('retains missing operands reported by the Rust grammar', () => {
  expect(parseCode('old +;', 'rust').errors.map(node => node.range)).toEqual([[5, 5]]);
});
