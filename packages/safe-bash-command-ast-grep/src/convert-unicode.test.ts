import { expect, it } from 'vitest';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { run } from './test-support.js';

// Recorded ast-grep 0.45.3 conversion results.
it.each([
  { input: '𐐨_name', toCase: 'capitalize', expected: '𐐀_name' },
  { input: '𐐨_name', toCase: 'pascalCase', expected: '𐐀Name' },
  { input: 'éFoo', toCase: 'capitalize', expected: 'ÉFoo' },
  { input: 'foo_bar', toCase: 'capitalize', expected: 'Foo_bar' },
  { input: '𐐨_name', toCase: 'upperCase', expected: '𐐀_NAME' }
])('converts $input with $toCase in diagnostics and file updates', async ({ input, toCase, expected }) => {
  const source = `f("${input}");\n`;
  const replacement = `g("${expected}")`;
  const rule = {
    id: 'convert', language: 'TypeScript', rule: { pattern: 'f($X)' },
    transform: {
      TEXT: 'substring($X, startChar=1, endChar=-1)',
      Y: `convert($TEXT, toCase=${toCase})`
    },
    message: '$TEXT → $Y', fix: 'g("$Y")'
  };
  const args = ['scan', '--inline-rules', JSON.stringify(rule), 'input.ts'];
  const preview = await run([...args, '--json=compact'], { '/input.ts': source });
  expect(preview.exitCode).toBe(0);
  expect(preview.stderr).toBe('');
  const matches = JSON.parse(preview.stdout);
  expect(matches).toHaveLength(1);
  expect(matches[0].metaVariables.transformed).toEqual({ TEXT: input, Y: expected });
  expect(matches[0].message).toBe(`${input} → ${expected}`);
  expect(matches[0].replacement).toBe(replacement);
  expect(await readFuseFile(preview.fs, '/input.ts')).toEqual(new TextEncoder().encode(source));

  const update = await run([...args, '-U'], { '/input.ts': source });
  expect(update.exitCode).toBe(0);
  expect(update.stderr).toBe('Applied 1 changes\n');
  const bytes = await readFuseFile(update.fs, '/input.ts');
  expect(new TextDecoder().decode(bytes)).toBe(`${replacement};\n`);
  expect(bytes).toEqual(new TextEncoder().encode(`${replacement};\n`));
});
