import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createRubyCommand, type RubyLimits } from './index.js';

for (const scenario of [
  { name: 'thread creation, state, scheduling and join', source: await readFile(new URL('./fixtures/threads.rb', import.meta.url), 'utf8'), output: 'done\nthreads ok\n' },
  { name: 'ordinary computation', source: 'puts (0...100).sum', output: '4950\n' },
]) test(`Ruby ${scenario.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const values = createCommandArguments(['-e', scenario.source]);
    const result = await createRubyCommand().execute({
      command: 'ruby', args: values.args, argumentValues: values, fs, cwd: '/', env: {},
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000),
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stdout).toString(), scenario.output);
    assert.equal(Buffer.concat(stderr).toString(), '');
  } finally { await fs.destroy(); }
});

for (const scenario of [
  { name: 'output', source: '3.times { Thread.new { puts "abc" }.join }', limits: { outputBytes: 8 } },
  { name: 'input', source: 'Thread.new { STDIN.read }.join', limits: { fileBytes: 8 } },
  { name: 'memory', source: 'Thread.new { "x" * (256 * 1024 * 1024) }.join', limits: { memoryBytes: 128 * 1024 * 1024 } },
] satisfies { name: string; source: string; limits: Partial<RubyLimits> }[]) test(`Ruby threads retain the ${scenario.name} budget`, async () => {
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [];
  try {
    const values = createCommandArguments(['-e', scenario.source]);
    const result = await createRubyCommand({ limits: scenario.limits }).execute({
      command: 'ruby', args: values.args, argumentValues: values, fs, cwd: '/', env: {},
      stdin: toByteSource('x'.repeat(32)), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000),
    });
    assert.equal(result.exitCode, 1);
    assert.match(Buffer.concat(stderr).toString(), scenario.name === 'memory' ? /memory|allocation|unreachable/i : new RegExp(`${scenario.name} limit`));
  } finally { await fs.destroy(); }
});
