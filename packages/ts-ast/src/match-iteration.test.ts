import { afterEach, expect, it, vi } from 'vitest';
import { findMatches, iterateMatches, parseCode } from './index.js';
import { patternNode } from './pattern.js';

vi.mock('./pattern.js', { spy: true });
afterEach(() => vi.restoreAllMocks());

it.each([4, 8, 16])('stops matching and capture allocation after two of %i calls', calls => {
  const tree = parseCode('g(z);' + 'f(a);'.repeat(calls), 'ts');
  const candidates = [...tree.walk()].filter(node => node.kind === 'CallExpression');
  const inspected = candidates.map(node => {
    const kind = node.kind;
    const get = vi.fn(() => kind);
    Object.defineProperty(node, 'kind', { get });
    return get;
  });
  const encode = vi.spyOn(TextEncoder.prototype, 'encode');
  vi.mocked(patternNode).mockClear();
  let count = 0;
  for (const match of iterateMatches(tree, 'f($X);')) {
    expect(match.captures.X).toMatchObject({ text: 'a', range: [7 + count * 5, 8 + count * 5] });
    if (++count === 2) break;
  }
  expect(count).toBe(2);
  expect(inspected.slice(0, 3).every(spy => spy.mock.calls.length > 0)).toBe(true);
  expect(inspected.slice(3).every(spy => spy.mock.calls.length === 0)).toBe(true);
  expect(encode.mock.calls.filter(([text]) => text === 'a')).toHaveLength(2);
  expect(patternNode).toHaveBeenCalledTimes(1);
});

it('preserves all-results searches, utilities, source order and UTF-8 capture ranges', () => {
  const tree = parseCode('g(z);f(é);f(猫);', 'ts');
  const utils = { call: 'f($X)' };
  const matches = findMatches(tree, { matches: 'call' }, utils);
  expect(Array.isArray(matches)).toBe(true);
  expect(matches.map(match => match.captures.X)).toMatchObject([
    { text: 'é', range: [7, 9] }, { text: '猫', range: [13, 16] }
  ]);
  expect([...iterateMatches(tree.root, { matches: 'call' }, utils)]).toEqual(matches);
});

it('does no work before consumption and cannot resume after a consumer stops', () => {
  const tree = parseCode('f(a);f(b);', 'ts');
  vi.mocked(patternNode).mockClear();
  const matches = iterateMatches(tree, 'f($X)');
  expect(patternNode).not.toHaveBeenCalled();
  for (const match of matches) {
    expect(match.captures.X?.text).toBe('a');
    break;
  }
  expect(matches.next().done).toBe(true);
  expect(patternNode).toHaveBeenCalledTimes(1);
});
