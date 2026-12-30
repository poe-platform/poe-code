import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { expect, it } from 'vitest';
import reference from './fixtures/rust-statements.json' with { type: 'json' };
import { run } from './test-support.js';

// Complete JSON and update results recorded with ast-grep 0.45.3.
const source = 'fn main() { let old = 1; foo(old); old; wrap(foo(old)); 1; let n = 1; true; let ok = true; }\n';
for (const strictness of ['smart', 'template']) {
  it.each(reference)(`preserves the recorded $label statement boundary with ${strictness}`, async expected => {
    const args = ['run', '--lang', 'rust', '-p', expected.pattern, '--strictness', strictness, '-r', 'changed();'];
    if (expected.label === 'selected-call') args.push('--selector', 'expression_statement');
    for (const route of ['file', 'stdin']) {
      const result = await run([...args, '--json=compact', route === 'file' ? 'input.rs' : '--stdin'], { '/input.rs': source }, source, {}, { command: 'sg' });
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe('');
      expect(JSON.parse(result.stdout)).toEqual(expected.matches.map(match => ({ ...match, file: route === 'file' ? 'input.rs' : 'STDIN' })));
      expect(new TextDecoder().decode(await readFuseFile(result.fs, '/input.rs'))).toBe(source);
    }
    const result = await run([...args, '-U', 'input.rs'], { '/input.rs': source }, '', {}, { command: 'sg' });
    expect(result.exitCode).toBe(expected.update.exitCode);
    expect(result.stdout).toBe(expected.update.stdout);
    expect(result.stderr).toBe(expected.update.stderr);
    expect(new TextDecoder().decode(await readFuseFile(result.fs, '/input.rs'))).toBe(expected.update.file);
  });
}
