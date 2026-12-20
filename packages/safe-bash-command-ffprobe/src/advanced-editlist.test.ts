import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand, evalSyncFfprobe } from './media.js';

const repeated = readFileSync(new URL('./fixtures/edit-list-repeated.m4a', import.meta.url));
const shifted = readFileSync(new URL('./fixtures/edit-list-shifted.m4a', import.meta.url));
async function probe(options: string[], bytes = repeated, limits = {}, input = '/in.m4a') {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/in.m4a', bytes);
  let stdout = '', stderr = '';
  const args = ['-v', 'error', ...options, '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'json', input];
  const result = await createFfprobeCommand({ limits }).execute({
    command: 'ffprobe', ...createCommandArguments(args), cwd: '/', env: {}, fs,
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  await fs.destroy();
  return { ...result, stdout, stderr, args };
}

for (const value of ['0', '1', 'false', 'true', 'no', 'yes', 'off', 'on']) {
  it(`accepts advanced_editlist=${value}`, async () => {
    const result = await probe(['-advanced_editlist', value]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).streams).toEqual([{ nb_read_packets: ['0', 'false', 'no', 'off'].includes(value) ? '35' : '36' }]);
  });
}
for (const format of [[], ['-f', 'mov']]) {
  it(`replays shifted edits with ${format.length ? 'forced MOV' : 'automatic detection'}`, async () => {
    const result = await probe([...format, '-advanced_editlist', '1'], shifted);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).streams).toEqual([{ nb_read_packets: '42' }]);
  });
}
for (const input of ['/in.m4a', 'pipe:0']) {
  it(`applies default edit replay through ${input}`, async () => {
    const result = await probe([], repeated, {}, input);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).streams).toEqual([{ nb_read_packets: '36' }]);
    // This optimization must decline inputs requiring the asynchronous edit index.
    expect(evalSyncFfprobe(undefined, result.args, () => repeated)).toBeUndefined();
  });
}
for (const advanced of ['0', '1']) it(`ignore_editlist overrides advanced_editlist=${advanced}`, async () => {
  const result = await probe(['-ignore_editlist', 'true', '-advanced_editlist', advanced]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).streams).toEqual([{ nb_read_packets: '35' }]);
});
for (const value of ['bogus', '2', '-1', '']) it(`rejects advanced_editlist=${JSON.stringify(value)}`, async () => {
  const result = await probe(['-advanced_editlist', value]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('-advanced_editlist requires');
});
for (const limits of [{ maxMemoryBytes: 1 }, { maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxSamplesPerTrack: 35 }]) {
  it(`retains ${Object.keys(limits)[0]} limits during edit replay`, async () => {
    const result = await probe(['-advanced_editlist', '1'], repeated, limits);
    expect(result.exitCode).not.toBe(0);
  });
}
