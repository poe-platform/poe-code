import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { createPopplerCommand, preloadPopplerWasm, type PopplerLimits } from './index.js';

before(() => preloadPopplerWasm(new URL('../dist/runtime/', import.meta.url)));

// Complete stderr recorded from the unmodified Poppler 26.12.0 runtime.
const expected = readFileSync(new URL('./fixtures/pdftoppm-help.txt', import.meta.url));

async function run(args: string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, context: Partial<CommandContext> = {}, limits: Partial<PopplerLimits> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const command = createPopplerCommand('pdftoppm', { limits });
  const result = await command.execute({ command: command.name, args, fs, cwd: '/', env: {},
    stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, ...context });
  return { exitCode: result.exitCode, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), writes: stderr.length };
}

for (const [args, exitCode] of [
  [['-h'], 0],
  [['-singlefile', '-cropbox', '-r72', '-png', '/flat.pdf', '/flat'], 99],
] as const) {
  test(`pdftoppm ${args.join(' ')} writes complete usage in bounded writes`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const result = await run([...args], fs);
      assert.equal(result.exitCode, exitCode);
      assert.equal(result.stdout.length, 0);
      assert.deepEqual(result.stderr, expected);
      assert.ok(result.writes <= 16, `${result.writes} stderr writes`);
    } finally { await fs.destroy(); }
  });
}

test('usage preserves output limits, rejected writes and recovery', async () => {
  const fs = createMemoryFuseFileSystem();
  const reason = new Error('help consumer closed');
  try {
    const limited = await run(['-h'], fs, {}, { maxOutputBytes: 1024 });
    assert.equal(limited.exitCode, 1);
    assert.match(limited.stderr.toString(), /output.*limit/i);
    await assert.rejects(run(['-h'], fs, {
      stderr: { async write(bytes) { if (Buffer.from(bytes).includes('Usage:')) throw reason; } }
    }), error => error === reason);
    const recovered = await run(['-h'], fs);
    assert.equal(recovered.exitCode, 0);
    assert.deepEqual(recovered.stderr, expected);
  } finally { await fs.destroy(); }
});
