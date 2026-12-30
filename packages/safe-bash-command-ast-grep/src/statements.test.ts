import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { expect, it } from 'vitest';
import reference from './fixtures/statements.json' with { type: 'json' };
import { run } from './test-support.js';

// Complete JSON and update results recorded with ast-grep 0.45.3.
for (const strictness of ['smart', 'template']) {
  it.each(reference)(`preserves the recorded $language $label boundary with ${strictness}`, async expected => {
    for (const selector of expected.label === 'statement' ? [[], ['--selector', 'expression_statement']] : [[]]) {
      const args = ['run', '--lang', expected.language, '-p', expected.pattern, '--strictness', strictness,
        '-r', 'bar(old);', ...selector];
      for (const route of ['file', 'stdin', 'stdin-bytes']) {
        const result = await run([...args, '--json=compact', route === 'file' ? expected.file : '--stdin'],
          { ['/' + expected.file]: expected.source }, expected.source, {}, {
            command: 'sg',
            ...(route === 'stdin-bytes' ? { stdin: (async function* () {
              for (const byte of new TextEncoder().encode(expected.source)) yield Uint8Array.of(byte);
            })() } : {})
          });
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe('');
        expect(JSON.parse(result.stdout)).toEqual(expected.matches.map(match => ({ ...match, file: route === 'file' ? expected.file : 'STDIN' })));
        expect(new TextDecoder().decode(await readFuseFile(result.fs, '/' + expected.file))).toBe(expected.source);
      }
      const result = await run([...args, '-U', expected.file], { ['/' + expected.file]: expected.source }, '', {}, { command: 'sg' });
      expect(result.exitCode).toBe(expected.update.exitCode);
      expect(result.stdout).toBe(expected.update.stdout);
      expect(result.stderr).toBe(expected.update.stderr);
      expect(new TextDecoder().decode(await readFuseFile(result.fs, '/' + expected.file))).toBe(expected.update.file);
    }
  });
}
