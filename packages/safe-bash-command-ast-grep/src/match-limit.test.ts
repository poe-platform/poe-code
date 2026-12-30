import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as ast from '@poe-code/ts-ast';
import { run } from './test-support.js';

vi.mock('@poe-code/ts-ast', { spy: true });
const searches: { produced: number; closed: boolean }[] = [];
beforeEach(async () => {
  searches.length = 0;
  const actual = await vi.importActual<typeof ast>('@poe-code/ts-ast');
  vi.mocked(ast.iterateMatches).mockImplementation(function* (...args) {
    const search = { produced: 0, closed: false };
    searches.push(search);
    try {
      for (const match of actual.iterateMatches(...args)) {
        search.produced++;
        yield match;
      }
    } finally { search.closed = true; }
  });
});
afterEach(() => vi.restoreAllMocks());
const args = ['--stdin', '--lang', 'ts', '-p', 'f($X);', '--json=stream'];

it.each([1, 2, 4, 8, 16])('bounds matching and captures with maxMatches=1 for %i calls', async calls => {
  const encode = vi.spyOn(TextEncoder.prototype, 'encode');
  const result = await run(args, {}, 'f(a);'.repeat(calls), { maxMatches: 1 });
  expect(result.exitCode).toBe(calls === 1 ? 0 : 2);
  expect(result.stderr).toBe(calls === 1 ? '' : 'ast-grep: match limit exceeded\n');
  expect(JSON.parse(result.stdout)).toMatchObject({ text: 'f(a);', metaVariables: { single: { X: { text: 'a' } } } });
  expect(encode.mock.calls.filter(([text]) => text === 'a')).toHaveLength(Math.min(calls, 2));
  expect(searches).toEqual([{ produced: Math.min(calls, 2), closed: true }]);
});

it('accepts an exactly fitting limit after a nonmatching prefix with UTF-8 captures', async () => {
  const result = await run(args, {}, 'g(z);f(é);f(猫);', { maxMatches: 2 });
  expect(result).toMatchObject({ exitCode: 0, stderr: '' });
  expect(result.stdout.trim().split('\n').map(line => JSON.parse(line).metaVariables.single.X)).toMatchObject([
    { text: 'é', range: { byteOffset: { start: 7, end: 9 } } },
    { text: '猫', range: { byteOffset: { start: 13, end: 16 } } }
  ]);
  expect(searches).toEqual([{ produced: 2, closed: true }]);
});

it('stops at the first overflow when an earlier rule consumed the budget', async () => {
  const rules = ['g($X)', 'f($X)'].map((pattern, i) => ({ id: String(i), language: 'TS', rule: { pattern } }));
  const result = await run(['scan', '--inline-rules', JSON.stringify(rules), '--stdin', '--json=stream'], {},
    'g(z);' + 'f(a);'.repeat(16), { maxMatches: 1 });
  expect(result).toMatchObject({ exitCode: 2, stderr: 'ast-grep: match limit exceeded\n' });
  expect(JSON.parse(result.stdout).ruleId).toBe('0');
  expect(searches).toEqual([{ produced: 1, closed: true }, { produced: 1, closed: true }]);
});

it('keeps the match budget cumulative across files', async () => {
  const result = await run(['-p', 'f($X)', '--json=stream', 'a.ts', 'b.ts'],
    { '/a.ts': 'f(z);', '/b.ts': 'f(a);'.repeat(16) }, '', { maxMatches: 1 });
  expect(result).toMatchObject({ exitCode: 2, stderr: 'ast-grep: match limit exceeded\n' });
  expect(JSON.parse(result.stdout).file).toBe('a.ts');
  expect(searches).toEqual([{ produced: 1, closed: true }, { produced: 1, closed: true }]);
});

it('does not charge suppressed or constrained-out matches to the budget', async () => {
  const rules = { id: 'call', language: 'TS', rule: { pattern: 'f($X)' }, constraints: { X: { regex: '^a$' } } };
  const result = await run(['scan', '--inline-rules', JSON.stringify(rules), '--stdin', '--json=stream'], {},
    '// ast-grep-ignore\nf(a);\nf(b);f(a);', { maxMatches: 1 });
  expect(result).toMatchObject({ exitCode: 0, stderr: '' });
  expect(JSON.parse(result.stdout).range.start.line).toBe(2);
});

it('does not start matching on pre-abort', async () => {
  const controller = new AbortController();
  const reason = new Error('already stopped');
  controller.abort(reason);
  await expect(run(args, {}, 'f(a);'.repeat(16), {}, { signal: controller.signal })).rejects.toBe(reason);
  expect(searches).toEqual([]);
});

it.each(['reject', 'abort'] as const)('closes matching when output backpressure ends in %s', async mode => {
  const controller = new AbortController();
  const reason = new Error('output stopped');
  let release!: () => void;
  let started!: () => void;
  const writing = new Promise<void>(resolve => { started = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const execution = run(args, {}, 'f(a);'.repeat(16), {}, {
    signal: controller.signal,
    stdout: { async write() {
      started();
      await blocked;
      if (mode === 'abort') controller.abort(reason);
      else throw reason;
    } }
  });
  const settled = mode === 'abort' ? expect(execution).rejects.toBe(reason)
    : expect(execution).resolves.toMatchObject({ exitCode: 2, stderr: 'ast-grep: output stopped\n' });
  await writing;
  try {
    expect(searches).toEqual([{ produced: 1, closed: false }]);
  } finally { release(); }
  await settled;
  expect(searches).toEqual([{ produced: 1, closed: true }]);
});
