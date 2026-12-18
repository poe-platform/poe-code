import { afterEach, expect, it, vi } from 'vitest';
import { findMatches, parseCode } from './index.js';

afterEach(() => vi.restoreAllMocks());

for (const count of [4, 6, 8]) {
  for (const variadics of [1, 2, 3, 4]) {
    it.each(['named', 'anonymous'])(`evaluates each absent suffix once with ${count} arguments and ${variadics} %s variadics`, mode => {
      const tree = parseCode(`f(${Array(count).fill('a').join(',')});`);
      const candidates = [...tree.walk()].filter(node => node.text === 'a');
      const reads = candidates.map(node => {
        const get = vi.fn(() => 'a');
        Object.defineProperty(node, 'text', { get });
        return get;
      });
      const encode = vi.spyOn(TextEncoder.prototype, 'encode');
      const names = Array.from({ length: variadics }, (_, i) => '$$$' + (mode === 'named' ? 'ABCD'[i] : ''));
      expect(findMatches(tree, `f(${names.join(',')},stop);`)).toEqual([]);
      expect(reads.map(get => get.mock.calls.length)).toEqual(Array(count).fill(1));
      // Every fresh continuation may capture once; failed continuations must not
      // allocate captures again for each of the partitions that reach them.
      const owner = `(${Array(count).fill('a').join(',')})`;
      const allocations = encode.mock.calls.filter(([text]) => text === owner).length;
      expect(allocations).toBeLessThanOrEqual(mode === 'named' ? variadics * (count + 2) : 0);
    });
  }
}

it('retains reluctant winners, empty captures and UTF-8 ranges', () => {
  const match = findMatches(parseCode('f(é,stop,猫,stop)'), 'f($$$A,stop,$$$B)')[0]!;
  expect(match.captures.A).toMatchObject({ many: true, text: 'é', range: [2, 4] });
  expect(match.captures.B).toMatchObject({ many: true, text: '猫,stop', range: [10, 18] });
  const empty = findMatches(parseCode('f(stop)'), 'f($$$A,stop,$$$B)')[0]!;
  expect(empty.captures.A).toMatchObject({ many: true, nodes: [], text: '' });
  expect(empty.captures.B).toMatchObject({ many: true, nodes: [], text: '' });
  expect(findMatches(parseCode('f(a,stop,b,stop)'), 'f($$$A,stop,$$$B)')[0]!.captures).toMatchObject({
    A: { text: 'a' }, B: { text: 'b,stop' }
  });
});

it.each([
  ['f(a,stop,a)', 'f($$$A,stop,$$$A)', 'a'],
  ['f(a,stop,b)', 'f($$$A,stop,$$$A)', undefined],
  ['f(a,b,stop,a,b)', 'f($$$A,$$$B,stop,$$$A)', 'a,b'],
  ['f(a,b,g(a,b))', 'f($$$A,$$$B,g($$$A))', 'a,b'],
  ['f(a,b,g(a,c))', 'f($$$A,$$$B,g($$$A))', undefined]
])('preserves binding-sensitive continuations in %s', (source, pattern, expected) => {
  const matches = findMatches(parseCode(source), pattern);
  expect(matches).toHaveLength(expected === undefined ? 0 : 1);
  expect(matches[0]?.captures.A?.text).toBe(expected);
});

it('keeps failures local to each search, candidate and incoming rule bindings', () => {
  const tree = parseCode('f(a,b,a);f(a,b,b);f(c,b,c)');
  const rule = { all: ['f($X,$$$REST)', 'f($$$A,$$$B,$X)'] };
  for (let i = 0; i < 2; i++) {
    expect(findMatches(tree, rule).map(match => match.node.text)).toEqual(['f(a,b,a)', 'f(c,b,c)']);
  }
});
