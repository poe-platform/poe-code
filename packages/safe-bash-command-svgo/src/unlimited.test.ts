import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { expect, test } from 'vitest';
import { createSvgoCommand, type SvgoLimits } from './index.js';

async function run(source: string, limits?: Partial<SvgoLimits>, file = false) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  const reservations: number[] = [];
  try {
    await writeFuseFile(fs, '/svgo.config.mjs', new TextEncoder().encode('export default { plugins: [] };'));
    if (file) await writeFuseFile(fs, '/input.svg', new TextEncoder().encode(source));
    const result = await createSvgoCommand(limits ? { limits } : {}).execute({
      command: 'svgo', args: file ? ['input.svg', '-o', '-'] : [], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(source),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { expect(Number.isFinite(bytes)).toBe(true); reservations.push(bytes); return () => {}; } }
    });
    return { ...result, stdout, stderr, reservations };
  } finally { await fs.destroy(); }
}

test.each([false, true])('omitted policies admit inputs over 1 MiB (file=%s)', async file => {
  const source = '<svg><text>' + 'a'.repeat(1048576) + '</text></svg>';
  const result = await run(source, undefined, file);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toBe(source);
});

test('explicit Infinity admits nesting beyond the former depth policy', async () => {
  const source = '<svg>' + '<g>'.repeat(300) + '<path/>' + '</g>'.repeat(300) + '</svg>';
  const result = await run(source, { maxInputBytes: Infinity, maxOutputBytes: Infinity, maxEntries: Infinity, maxLayoutCost: Infinity });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toBe(source);
});

test('finite byte policies still reject before publication', async () => {
  for (const limits of [{ maxInputBytes: 100 }, { maxOutputBytes: 100 }]) {
    const result = await run('<svg><text>' + 'a'.repeat(101) + '</text></svg>', limits);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('byte limit exceeded');
  }
});

test('unlimited policy keeps internal DTD entities disabled', async () => {
  const result = await run('<!DOCTYPE svg [<!ENTITY text "hello">]><svg/>');
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('DTD entities are not supported');
});

test('caller cancellation stops a config loop before output', async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error('cancel config');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await writeFuseFile(fs, '/svgo.config.mjs', new TextEncoder().encode('while(true) {}'));
    timer = setTimeout(() => controller.abort(reason), 100);
    await expect(createSvgoCommand().execute({
      command: 'svgo', args: [], fs, cwd: '/', env: {}, signal: controller.signal,
      stdin: toByteSource('<svg/>'),
      stdout: { async write() { throw new Error('unexpected output'); } },
      stderr: { async write() { throw new Error('unexpected diagnostic'); } }
    })).rejects.toBe(reason);
  } finally { clearTimeout(timer); await fs.destroy(); }
});
