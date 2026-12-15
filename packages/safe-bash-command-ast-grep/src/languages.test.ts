import { expect, it } from 'vitest';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { run } from './test-support.js';

it('selects Python explicitly and reports captures and UTF-8 spans', async () => {
  const result = await run(['-l', 'python', '-p', 'print($X)', '--stdin', '--json=compact'], {}, '# é\nprint(value)\n');
  expect(result.stderr).toBe('');
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject([{
    file: 'STDIN', text: 'print(value)', range: { byteOffset: { start: 5, end: 17 } },
    metaVariables: { single: { X: { text: 'value' } } }
  }]);
});

it('discovers and updates Python alongside TypeScript, leaving unknown extensions untouched', async () => {
  const files = { '/a.py': 'print(value)\n', '/b.ts': 'print(value);\n', '/c.txt': 'print(value)\n' };
  const result = await run(['-p', 'print($X)', '-r', 'changed($X)', '-U', '--json=compact'], files);
  expect(result.stderr).toBe('');
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout).map((row: {file: string}) => row.file)).toEqual(['a.py', 'b.ts']);
  for (const [file, source] of Object.entries(files)) {
    expect(new TextDecoder().decode(await readFuseFile(result.fs, file)))
      .toBe(file.endsWith('.txt') ? source : source.replace('print', 'changed'));
  }
});

it('supports Python rules through sg and returns no-match status without changes', async () => {
  const source = 'print(value)\n';
  const rules = 'id: python-print\nlanguage: Python\nrule:\n  pattern: print($X)\nfix: log($X)\n';
  const matched = await run(['scan', '--inline-rules', rules, '--json=compact', '-U', 'a.py'],
    {'/a.py': source}, '', {}, {command: 'sg'});
  expect(matched.exitCode).toBe(0);
  expect(matched.stderr).toBe('');
  expect(JSON.parse(matched.stdout)).toMatchObject([{ruleId: 'python-print', replacement: 'log(value)'}]);
  expect(new TextDecoder().decode(await readFuseFile(matched.fs, '/a.py'))).toBe('log(value)\n');
  const missing = await run(['-p', 'missing($X)', '--json=compact', 'a.py'], {'/a.py': source}, '', {}, {command: 'sg'});
  expect(missing).toMatchObject({exitCode: 1, stderr: '', stdout: '[]\n'});
  expect(new TextDecoder().decode(await readFuseFile(missing.fs, '/a.py'))).toBe(source);
});

it('keeps Python rewrites within existing input and match budgets', async () => {
  const source = 'print(a)\nprint(b)\n';
  for (const limits of [{maxMatches: 1}, {maxInputBytes: 1}]) {
    const result = await run(['-p', 'print($X)', '-r', 'log($X)', '-U', 'a.py'], {'/a.py': source}, '', limits);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('maxInputBytes' in limits ? 'EFBIG' : 'match limit exceeded');
    expect(new TextDecoder().decode(await readFuseFile(result.fs, '/a.py'))).toBe(source);
  }
});
