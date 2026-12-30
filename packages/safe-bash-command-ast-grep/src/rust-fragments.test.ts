import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { expect, it } from 'vitest';
import reference from './fixtures/rust-fragments.json' with { type: 'json' };
import { run } from './test-support.js';

const rule = 'id: literal\nlanguage: Rust\nseverity: warning\nrule:\n  pattern: foo($X)\nconstraints:\n  X:\n    pattern: old\nfix: bar($X)\n';
// Complete JSON, diagnostics and statuses recorded with ast-grep 0.45.3.
for (const route of ['file', 'stdin', 'one-byte-stdin']) {
  it.each(reference)(`matches the recorded Rust $name result through ${route}`, async expected => {
    const args = expected.name === 'constraint'
      ? ['scan', '--inline-rules', rule]
      : ['run', '--lang', 'rust', '-p', { identifier: 'old', absent: 'other', 'call-control': 'foo($X)' }[expected.name]!];
    const input = 'fn main() { foo(old); }';
    const result = await run([...args, route === 'file' ? 'input.rs' : '--stdin', '--json=compact'], { '/input.rs': input }, input, {}, {
      command: 'sg',
      ...(route === 'one-byte-stdin' ? { stdin: (async function* () {
        for (const byte of new TextEncoder().encode(input)) yield new Uint8Array([byte]);
      })() } : {})
    });
    expect(result.stderr).toBe(expected.stderr);
    expect(result.exitCode).toBe(expected.exitCode);
    const matches = JSON.parse(expected.stdout) as { file: string }[];
    expect(JSON.parse(result.stdout)).toEqual(matches.map(match => ({ ...match, file: route === 'file' ? 'input.rs' : 'STDIN' })));
  });
}

const source = '// π🙂\nfn work() {\n  foo(old);\n  foo(other);\n  // ast-grep-ignore: migration\n  foo(old);\n  wrap(foo(old));\n}\n';
for (const relation of ['constraint', 'has']) {
  for (const route of ['inline', 'rulefile']) {
    it(`updates only the selected Rust calls through ${relation} and ${route}`, async () => {
      const rules = `id: migration\nlanguage: Rust\nseverity: warning\nrule:\n  pattern: foo($X)\n${relation === 'has'
        ? '  has:\n    pattern: old\n    stopBy: end\n'
        : 'constraints:\n  X:\n    pattern: old\n'}transform:\n  NAME:\n    convert:\n      source: $X\n      toCase: upperCase\nfix: bar($NAME)\n`;
      const args = route === 'inline' ? ['--inline-rules', rules] : ['--rule', 'rules.yml'];
      const result = await run(['scan', ...args, '-U', 'input.rs'], { '/input.rs': source, '/rules.yml': rules });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe('Applied 2 changes\n');
      expect(new TextDecoder().decode(await readFuseFile(result.fs, '/input.rs'))).toBe(
        '// π🙂\nfn work() {\n  bar(OLD);\n  foo(other);\n  // ast-grep-ignore: migration\n  foo(old);\n  wrap(bar(OLD));\n}\n'
      );
    });
  }
}

it('rejects malformed Rust patterns before updating files', async () => {
  const result = await run(['run', '--lang', 'rust', '-p', 'old +', '-r', 'new', '-U', 'input.rs'], { '/input.rs': source }, '', {}, { command: 'sg' });
  expect(result.exitCode).toBe(2);
  expect(result.stdout).toBe('');
  expect(result.stderr).toContain('Invalid rust pattern');
  expect(new TextDecoder().decode(await readFuseFile(result.fs, '/input.rs'))).toBe(source);
});
