import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { run } from './test-support.js';

const corpus = JSON.parse(readFileSync(new URL('../fixtures/spread.json', import.meta.url), 'utf8')) as {
  version: string;
  cases: { name: string; source: string; pattern: string; matches: unknown[] }[];
};

describe(corpus.version, () => {
  it.each(corpus.cases)('captures $name', async ({ source, pattern, matches }) => {
    for (const command of ['ast-grep', 'sg']) {
      const result = await run(['run', '-p', pattern, '--json=compact', 'input.ts'],
        { '/input.ts': source }, '', {}, { command });
      expect(result).toMatchObject({ exitCode: 0, stderr: '' });
      expect(JSON.parse(result.stdout)).toEqual(matches);
    }
  });
});

it('rewrites complete spread captures without losing trivia or splitting UTF-8 spans', async () => {
  const source = '// 😀\r\nfoo(... /* keep */ éx); // end\n';
  const result = await run(['-p', 'foo($X)', '-r', 'bar($X)', '-U', '--json=compact', 'input.ts'],
    { '/input.ts': source });
  expect(result).toMatchObject({ exitCode: 0, stderr: '' });
  expect(JSON.parse(result.stdout)).toMatchObject([{
    replacement: 'bar(... /* keep */ éx)', replacementOffsets: { start: 9, end: 32 },
    metaVariables: { single: { X: {
      text: '... /* keep */ éx', range: { byteOffset: { start: 13, end: 31 } }
    } } }
  }]);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, '/input.ts')))
    .toBe('// 😀\r\nbar(... /* keep */ éx); // end\n');
});
