import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { expect, it } from 'vitest';
import reference from './fixtures/semicolons.json' with { type: 'json' };
import { run } from './test-support.js';

// JSON previews and ordinary file updates recorded with ast-grep 0.45.3.
it.each(reference)('matches and rewrites bare semicolons in $language', async expected => {
  const args = ['run', '--lang', expected.language, '-p', ';', '-r', '; /* marker */'];
  for (const route of ['file', 'stdin']) {
    for (const chunkSize of route === 'stdin' ? [1, Infinity] : [Infinity]) {
      const result = await run([...args, '--json=compact', route === 'file' ? expected.file : '--stdin'],
        { [`/${expected.file}`]: expected.source }, '', {}, {
          command: 'sg',
          stdin: (async function* () {
            const bytes = new TextEncoder().encode(expected.source);
            for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.slice(offset, offset + chunkSize);
          })()
        });
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe('');
      expect(JSON.parse(result.stdout)).toEqual(expected.matches.map(match => ({ ...match, file: route === 'file' ? expected.file : 'STDIN' })));
      expect(new TextDecoder().decode(await readFuseFile(result.fs, `/${expected.file}`))).toBe(expected.source);
    }
  }
  const result = await run([...args, '-U', expected.file], { [`/${expected.file}`]: expected.source }, '', {}, { command: 'sg' });
  expect(result.exitCode).toBe(expected.update.exitCode);
  expect(result.stdout).toBe(expected.update.stdout);
  expect(result.stderr).toBe(expected.update.stderr);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, `/${expected.file}`))).toBe(expected.update.file);
});
