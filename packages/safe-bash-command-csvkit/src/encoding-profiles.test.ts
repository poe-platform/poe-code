import { expect, test } from 'vitest';
import { run, type CsvkitRequest, type CsvkitLimitOptions } from './engine.js';
import { pythonCodecs } from './codecs/python.js';
import { createCsvkitCommand } from './command.js';
import type { CommandContext } from 'safe-bash-contracts';

async function invoke(input: Uint8Array, request: CsvkitRequest, outputEncoding = 'utf-8', limits: CsvkitLimitOptions = {}) {
  const stdout: number[] = [], stderr: number[] = [];
  const status = await run(request, {
    cwd: '/', env: { PYTHONIOENCODING: outputEncoding },
    fs: { async readFile() { return input; }, async writeFile() { throw Error('unexpected file write'); } },
    stdin: (async function* () { yield input; })(), stdinIsDefault: false,
    stdout: { async write(bytes) { stdout.push(...bytes); } }, stderr: { async write(bytes) { stderr.push(...bytes); } },
    codecs: pythonCodecs, compression: [], databases: [],
    locale: { profile: 'C', timezone: 'UTC', formatNumber: () => '' }, clock: { now: () => 0 },
    terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 },
    limits, signal: new AbortController().signal, registerCleanup() {}
  });
  return { status, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) };
}

test('portable csvcut uses the packaged multibyte decoder', async () => {
  const stdout: number[] = [], stderr: number[] = [];
  const result = await createCsvkitCommand({ name: 'csvcut' }).execute({
    command: 'csvcut', args: ['-e', 'shift_jis'], cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: (async function* () { yield Uint8Array.from(Buffer.from('96bc914f0a93fa967b0a', 'hex')); })(),
    stdout: { async write(bytes: Uint8Array) { stdout.push(...bytes); } }, stderr: { async write(bytes: Uint8Array) { stderr.push(...bytes); } },
    fs: {}
  } as unknown as CommandContext);
  expect({ ...result, stdout: Buffer.from(stdout).toString(), stderr: Buffer.from(stderr).toString() })
    .toEqual({ exitCode: 0, stdout: '名前\n日本\n', stderr: '' });
});

test.each([
  ['cp1252', 4, 0, '6e0ae90a'],
  ['utf-16', 7, 78, '6e000a00'],
  ['utf-16', 8, 0, '6e000a00e9000a00']
])('SDK %s output accounts for encoded bytes with limit %i', async (encoding, maxOutputBytes, status, hex) => {
  const result = await invoke(new TextEncoder().encode('n\né\n'), { command: 'csvcut', settings: { encoding: 'utf-8' } }, encoding, { maxOutputBytes });
  expect(result.status).toBe(status);
  expect(result.stdout.toString('hex')).toBe(hex);
  expect(result.stderr.length).toBe(0);
});

test('stdout replacement and stderr backslash replacement use separate codec state', async () => {
  const input = new TextEncoder().encode('é\n😀\n');
  const replacement = await invoke(input, { command: 'csvcut', settings: { encoding: 'utf-8' } }, 'ascii:replace');
  expect(replacement).toEqual({ status: 0, stdout: Buffer.from('?\n?\n'), stderr: Buffer.alloc(0) });
  const failure = await invoke(input, { command: 'csvcut', settings: { encoding: 'utf-8', columns: 'missing' } }, 'ascii:ignore');
  expect(failure.status).toBe(1);
  expect(failure.stdout.length).toBe(0);
  expect(failure.stderr.toString()).toContain("Column names are: '\\xe9'");
});

test('strict output failures retain preceding rows and report the Python exception', async () => {
  const result = await invoke(new TextEncoder().encode('n\né\n'), { command: 'csvcut', settings: { encoding: 'utf-8' } }, 'ascii');
  expect(result.status).toBe(1);
  expect(result.stdout.toString()).toBe('n\n');
  expect(result.stderr.toString()).toBe("UnicodeEncodeError: 'ascii' codec can't encode character '\\xe9' in position 0: ordinal not in range(128)\n");
});
