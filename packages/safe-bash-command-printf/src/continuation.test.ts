import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { createCommandArguments, shellValueFromBytes, toByteSource, type CommandContext } from 'safe-bash-contracts';
import * as printf from './index.js';

async function run(values: (string | Uint8Array)[], stepped: boolean, env: Record<string, string> = {}, limits = { maxWidth: 1_000_000, maxPrecision: 1000 }) {
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const counts: { name: string; count: number; output: number }[] = [];
  const arguments_ = createCommandArguments(values.map(value => typeof value === 'string' ? value : shellValueFromBytes(value)));
  const context: CommandContext = { command: 'printf', args: arguments_.args, argumentValues: arguments_, cwd: '/', env, fs,
    stdin: toByteSource(new Uint8Array()), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } };
  const assign = async (name: string, count: number) => { counts.push({ name, count, output: Buffer.concat(stdout).length }); };
  let exitCode: number | undefined, error: string | undefined, steps = 0;
  try {
    if (stepped) {
      let state = { offset: 0, argument: 1, passStart: 1, count: 0, exitCode: 0, stopped: false };
      for (;;) {
        assert.ok(++steps < 100, 'formatter must terminate');
        const event = await printf.advancePrintf(context, state, 0, limits);
        state = JSON.parse(JSON.stringify(state));
        if (event.kind === 'count') await assign(event.name, event.count);
        if (event.kind === 'done') { exitCode = event.exitCode; break; }
      }
    } else exitCode = (await printf.formatPrintf(context, 0, assign, limits)).exitCode;
  } catch (reason) { error = (reason as Error).message; }
  finally { await fs.destroy(); }
  return { stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString(), counts, exitCode, error };
}

test('a serialized printf cursor resumes after each count assignment without replaying output', async () => {
  const result = await run(['a%s%n:%s%n!', 'bc', 'first', 'd', 'second', 'e', 'third'], true);
  assert.equal(result.error, undefined);
  assert.equal(result.stdout.toString(), 'abc:d!ae:!');
  assert.deepEqual(result.counts, [
    { name: 'first', count: 3, output: 3 }, { name: 'second', count: 5, output: 5 }, { name: 'third', count: 2, output: 8 },
  ]);
  assert.equal(result.exitCode, 0);
});

for (const [name, args, env] of [
  ['literal and percent', ['left%%right\\n'], {}],
  ['no operands', [], {}],
  ['empty format with operands', ['', 'unused'], {}],
  ['dynamic fields', ['%*.*s%n', '-5', '2', 'abcd', 'n', '3', '-1', 'z', 'm'], {}],
  ['integer diagnostics', ['x%d%n%s', '08', 'n', 'tail'], {}],
  ['float diagnostics', ['%f%n', 'bad', 'n'], {}],
  ['escape stop', ['%b%n', 'one\\ctwo', 'n'], {}],
  ['literal stop', ['a\\cignored%s', 'unused'], {}],
  ['escape warnings', ['%b%n', '\\x', 'n'], {}],
  ['invalid format after output', ['first%s%!tail', 'second'], {}],
  ['invalid time format', ['a%(x)z%n', 'n'], {}],
  ['time start', ['%(%Y-%m-%d)T%n', '-2', 'n'], { TZ: 'UTC' }],
  ['numeric locale', ["%'d %.1f%n", '1234567', '1,5', 'n'], { LC_ALL: 'de_DE.UTF-8' }],
  ['wide and quote', ['%5ls %Q%n', 'é😀', 'a b', 'n'], { LC_ALL: 'C.UTF-8' }],
  ['legacy locale', ['%ls %q%n', Uint8Array.of(0xe9), Uint8Array.of(0xe9), 'n'], { LC_ALL: 'fr_FR.ISO-8859-1' }],
  ['raw format and operand', [Uint8Array.of(0xff, 37, 115, 37, 110), Uint8Array.of(0xfe), 'n'], {}],
  ['embedded nul', ['a%c%nz', '', 'n'], {}],
  ['option terminator', ['--', '-%s%n', 'x', 'n'], {}],
  ['option terminator without format', ['--'], {}],
  ['option-like format', ['--', '-v%s%n', 'x', 'n'], {}],
  ['dynamic fields after option terminator', ['--', '%*.*s%n', '-5', '2', 'abcd', 'n', '3', '-1', 'z', 'm'], {}],
  ['raw bytes after option terminator', ['--', Uint8Array.of(0xff, 37, 115, 37, 110), Uint8Array.of(0xfe), 'n'], {}],
] as const) test(`stepped formatting preserves ${name}`, async () => {
  const args_ = [...args], env_ = { ...env };
  assert.deepEqual(await run(args_, true, env_), await run(args_, false, env_));
});

test('stepped formatting preserves configured limits after an earlier count assignment', async () => {
  const values = ['x%n%4s', 'n', 'y'], limits = { maxWidth: 3, maxPrecision: 2 };
  const result = await run(values, true, {}, limits);
  assert.equal(result.error, 'format width or precision is too large');
  assert.equal(result.stdout.toString(), 'x');
  assert.deepEqual(result.counts, [{ name: 'n', count: 1, output: 1 }]);
  assert.deepEqual(result, await run(values, false, {}, limits));
});

test('raw format and operand bytes survive cursor serialization and contribute to counts', async () => {
  const result = await run([Uint8Array.of(0xff, 37, 115, 37, 110), Uint8Array.of(0xfe), 'n'], true);
  assert.deepEqual(result.stdout, Buffer.from([0xff, 0xfe]));
  assert.deepEqual(result.counts, [{ name: 'n', count: 2, output: 2 }]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.error, undefined);
});

test('cancellation between steps leaves the saved cursor and committed output unchanged', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), output: Uint8Array[] = [];
  const context: CommandContext = { command: 'printf', args: ['first%s', 'second'], cwd: '/', env: {}, fs,
    stdin: toByteSource(new Uint8Array()), signal: controller.signal,
    stdout: { async write(bytes) { output.push(bytes.slice()); } }, stderr: { async write() {} } };
  const state = { offset: 0, argument: 1, passStart: 1, count: 0, exitCode: 0, stopped: false };
  try {
    assert.deepEqual(await printf.advancePrintf(context, state, 0), { kind: 'continue' });
    const saved = JSON.parse(JSON.stringify(state));
    const reason = new Error('pause'); controller.abort(reason);
    await assert.rejects(printf.advancePrintf(context, state, 0), error => error === reason);
    assert.deepEqual(state, saved);
    assert.equal(Buffer.concat(output).toString(), 'first');
    const next = { ...context, signal: new AbortController().signal };
    await printf.advancePrintf(next, saved, 0);
    assert.deepEqual(await printf.advancePrintf(next, saved, 0), { kind: 'done', exitCode: 0 });
    assert.equal(Buffer.concat(output).toString(), 'firstsecond');
  } finally { await fs.destroy(); }
});
