import { expect, it } from 'vitest';
import { findMatches, parseCode, rewriteCode } from './index.js';

// Named capture text/ranges recorded with ast-grep 0.45.3.
it.each([
  ['foo(...xs);', 'foo($X)', '...xs', [4, 9]],
  ['foo(...xs, y);', 'foo($X, $Y)', '...xs', [4, 9]],
  ['const a = [...xs];', '[$X]', '...xs', [11, 16]],
  ['foo(xs);', 'foo($X)', 'xs', [4, 6]]
])('captures a complete expression in %s', (source, pattern, text, range) => {
  const matches = findMatches(parseCode(source), pattern);
  expect(matches).toHaveLength(1);
  expect(matches[0]!.captures.X).toMatchObject({ text, range });
  expect(matches[0]!.captures.X!.nodes).toHaveLength(1);
});

it.each(['ts', 'tsx', 'js', 'jsx'])('preserves spread trivia and tree links in %s', language => {
  const source = '// 😀\r\nfoo(... /* keep */ éx, ...[a, b]); // end\n';
  const tree = parseCode(source, language);
  expect(tree.errors).toEqual([]);
  expect([...tree.walk()].filter(n => !n.children.length).map(n => n.text).join('')).toBe(source);
  for (const node of tree.walk()) {
    expect(new TextDecoder().decode(new TextEncoder().encode(source).slice(...node.range))).toBe(node.text);
    node.children.forEach((child, i) => {
      expect(child.parent).toBe(node);
      expect(child.previousSibling).toBe(node.children[i - 1]);
      expect(child.nextSibling).toBe(node.children[i + 1]);
    });
  }
  const capture = findMatches(tree, 'foo($X, $Y)')[0]?.captures.X;
  expect(capture).toMatchObject({ text: '... /* keep */ éx', range: [13, 31] });
  expect(rewriteCode(tree, 'foo($X, $Y)', 'bar($X, $Y)'))
    .toBe('// 😀\r\nbar(... /* keep */ éx, ...[a, b]); // end\n');
  expect(rewriteCode(tree, 'foo(...$X, $Y)', 'bar($X, $Y)'))
    .toBe('// 😀\r\nbar(éx, ...[a, b]); // end\n');
});

it.each([
  ['foo(...xs, y, ...zs)', 'foo($$$ARGS)'],
  ['[...xs, y, ...zs]', '[$$$ARGS]']
])('keeps each spread as one variadic entry in %s', (source, pattern) => {
  const capture = findMatches(parseCode(source), pattern)[0]!.captures.ARGS!;
  expect(capture.nodes.map(n => n.text)).toEqual(['...xs', 'y', '...zs']);
  expect(capture.text).toBe('...xs, y, ...zs');
});

it('compares repeated spread captures structurally', () => {
  const tree = parseCode('foo(...xs, ... /* keep */ xs); foo(...xs, ...ys); foo(...xs, xs);');
  expect(findMatches(tree, 'foo($X, $X)').map(m => m.node.text))
    .toEqual(['foo(...xs, ... /* keep */ xs)']);
});

it('retains errors for a missing spread operand', () => {
  const tree = parseCode('foo(...);');
  expect(tree.errors.length).toBeGreaterThan(0);
  expect(findMatches(tree, 'foo($X)')).toEqual([]);
});
