import { readFileSync } from 'node:fs';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { findMatches, parseCode } from '@poe-code/ts-ast';
import { expect, it, vi } from 'vitest';
import { replacement } from './fixes.js';
import { run } from './test-support.js';

const { cases } = JSON.parse(readFileSync(new URL('../fixtures/native-indentation.json', import.meta.url), 'utf8')) as {
  cases: { name: string; source: string; pattern: string; rewrite: string; replacement: string; updated: string; preview: string }[];
};

it.each(cases)('agrees with native $name indentation in JSON, preview and updated bytes', async fixture => {
  const args = ['-p', fixture.pattern, '-r', fixture.rewrite, 'a.ts'];
  const files = { '/a.ts': fixture.source, '/unrelated.ts': 'untouched();\r\n' };
  for (const flags of [['--json=compact'], [], ['-U']]) {
    const result = await run([...args, ...flags], files);
    expect(result.stderr).toBe(flags.includes('-U') ? 'Applied 1 changes\n' : '');
    expect(result.exitCode).toBe(0);
    if (flags.includes('--json=compact')) {
      expect(JSON.parse(result.stdout)).toMatchObject([{ replacement: fixture.replacement }]);
    } else {
      expect(result.stdout).toBe(flags.includes('-U') ? '' : fixture.preview);
    }
    expect(new TextDecoder().decode(await readFuseFile(result.fs, '/a.ts')))
      .toBe(flags.includes('-U') ? fixture.updated : fixture.source);
    expect(new TextDecoder().decode(await readFuseFile(result.fs, '/unrelated.ts'))).toBe(files['/unrelated.ts']);
  }
});

it('rejects indentation expansion before allocating its padding or writing the file', async () => {
  const source = ' '.repeat(400) + 'foo();';
  const match = findMatches(parseCode(source, 'ts'), 'foo()')[0]!;
  const repeat = vi.spyOn(String.prototype, 'repeat');
  try {
    expect(() => replacement('bar(\n1\n)', match, {}, true, 32, [source])).toThrow('output byte limit exceeded');
    const result = await run(['-p', 'foo()', '-r', 'bar(\n1\n)', '-U', 'a.ts'], { '/a.ts': source }, '', { maxOutputBytes: 32 });
    expect(result.stderr).toContain('output byte limit exceeded');
    expect(result.exitCode).toBe(2);
    expect(repeat.mock.calls.some(([count]) => count >= 400)).toBe(false);
    expect(new TextDecoder().decode(await readFuseFile(result.fs, '/a.ts'))).toBe(source);
  } finally {
    repeat.mockRestore();
  }
});

it('charges UTF-8 captures and added indentation against the exact replacement budget', () => {
  const source = '  foo("é😀");';
  const match = findMatches(parseCode(source, 'ts'), 'foo($A)')[0]!;
  const template = 'bar(\n  $A,\n  $A\n)';
  const expected = 'bar(\n    "é😀",\n    "é😀"\n  )';
  const bytes = new TextEncoder().encode(expected).length;
  expect(replacement(template, match, {}, true, bytes, [source])).toBe(expected);
  expect(() => replacement(template, match, {}, true, bytes - 1, [source])).toThrow('output byte limit exceeded');
});

it('indents multiline transforms while leaving diagnostic messages unformatted', async () => {
  const rule = {
    id: 'multiline', language: 'TS', rule: { pattern: 'foo($A)' },
    transform: { B: { replace: { source: '$A', replace: 'value', by: 'first\nsecond' } } },
    fix: 'bar(\n  $B\n)', message: 'Value $B'
  };
  const result = await run(['scan', '--inline-rules', JSON.stringify(rule), '--json=compact', 'a.ts'], {
    '/a.ts': 'if (ok) {\n  foo(value);\n}\n'
  });
  expect(result.stderr).toBe('');
  expect(JSON.parse(result.stdout)).toMatchObject([{
    replacement: 'bar(\n    first\n    second\n  )', message: 'Value first\nsecond'
  }]);
});

it('keeps earlier file updates when a later multiline replacement exceeds the budget', async () => {
  const source = ' '.repeat(400) + 'foo();';
  const result = await run(['-p', 'foo()', '-r', 'bar(\n1\n)', '-U', 'a.ts', 'b.ts'],
    { '/a.ts': 'foo();\n', '/b.ts': source }, '', { maxOutputBytes: 100 });
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain('output byte limit exceeded');
  expect(new TextDecoder().decode(await readFuseFile(result.fs, '/a.ts'))).toBe('bar(\n1\n);\n');
  expect(new TextDecoder().decode(await readFuseFile(result.fs, '/b.ts'))).toBe(source);
});

it('does not update a file when cancelled after reporting its multiline JSON replacement', async () => {
  const fixture = cases[0]!;
  const controller = new AbortController();
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/a.ts', new TextEncoder().encode(fixture.source));
  // JSON reports replacements before committing the file.
  await expect(run(['-p', fixture.pattern, '-r', fixture.rewrite, '--json=stream', '-U', 'a.ts'], {}, '', {}, {
    fs,
    signal: controller.signal,
    stdout: { async write(bytes) {
      if (new TextDecoder().decode(bytes).includes('bar(')) controller.abort(new Error('stop'));
    } }
  })).rejects.toThrow('stop');
  expect(new TextDecoder().decode(await readFuseFile(fs, '/a.ts'))).toBe(fixture.source);
});
