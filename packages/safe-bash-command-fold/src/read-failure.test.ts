import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FsError, type ByteSource, type CommandContext } from 'safe-bash-contracts';
import { settings } from 'safe-bash-text-stream-engine/stream-inspection/shared';
import { createFoldCommand } from './family.js';
import { nativeSource } from './test-filesystem.js';

const encoder = new TextEncoder();

function failingInput(bytes: Uint8Array) {
  let pulls = 0, closes = 0;
  return {
    source: {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            if (++pulls === 1) return { done: false as const, value: bytes };
            throw new FsError('EIO');
          },
          async return() { closes++; return { done: true as const, value: undefined }; },
        };
      },
    },
    pulls: () => pulls,
    closes: () => closes,
  };
}

async function fixture(stdin: ByteSource, args: readonly string[] = []) {
  const stdout: number[] = [], stderr: number[] = [];
  const context: CommandContext = {
    command: 'fold', args, cwd: '/vfs', env: {}, signal: new AbortController().signal,
    stdin, fs: await nativeSource([], () => stdin),
    stdout: { async write(bytes) { stdout.push(...bytes); } },
    stderr: { async write(bytes) { stderr.push(...bytes); } },
  };
  return { context, stdout, stderr };
}

for (const [label, bytes] of [
  ['unterminated text', encoder.encode('abc')],
  ['completed lines and a tail', encoder.encode('first\nsecond\nabc')],
  ['incomplete UTF-8', Uint8Array.of(97, 0xe2, 0x82)],
] as const) {
  test(`family fold retains ${label} after a read error and closes stdin once`, async () => {
    const input = failingInput(bytes);
    const f = await fixture(input.source);
    const result = await createFoldCommand(settings({})).execute(f.context);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(f.stdout, [...bytes]);
    assert.match(new TextDecoder().decode(Uint8Array.from(f.stderr)), /input\/output error/);
    assert.equal(input.pulls(), 2);
    assert.equal(input.closes(), 1);
  });
}

test('family fold retains the failed file tail before continuing later files', async () => {
  const input = failingInput(encoder.encode('abc'));
  const f = await fixture(input.source, ['/bad', '/ok']);
  const opened: string[] = [];
  const fs = await nativeSource(['/bad', '/ok'], path => {
    opened.push(path);
    return path === '/bad' ? input.source : (async function* () { yield encoder.encode('xy'); })();
  });
  assert.equal((await createFoldCommand(settings({})).execute({ ...f.context, fs })).exitCode, 1);
  assert.deepEqual(f.stdout, [...encoder.encode('abcxy')]);
  assert.match(new TextDecoder().decode(Uint8Array.from(f.stderr)), /input\/output error/);
  assert.deepEqual(opened, ['/bad', '/ok']);
  assert.equal(input.pulls(), 2);
  assert.equal(input.closes(), 1);
});

for (const [label, limits] of [
  ['input', { maxInputBytes: 2 }],
  ['record', { maxRecordBytes: 2 }],
  ['work', { maxSteps: 3 }],
  ['recovery work', { maxSteps: 5 }],
  ['output', { maxOutputBytes: 2 }],
] as const) {
  test(`family fold does not recover from a ${label} limit`, async () => {
    const input = failingInput(encoder.encode('abc'));
    const f = await fixture(input.source);
    assert.equal((await createFoldCommand(settings({ limits })).execute(f.context)).exitCode, 1);
    assert.deepEqual(f.stdout, []);
    assert.match(new TextDecoder().decode(Uint8Array.from(f.stderr)), /limit exceeded/);
    assert.equal(input.closes(), 1);
  });
}

test('family fold does not flush its tail after downstream EPIPE', async () => {
  const input = failingInput(encoder.encode('first\nabc'));
  const f = await fixture(input.source);
  let writes = 0;
  const result = await createFoldCommand(settings({})).execute({ ...f.context,
    stdout: { async write() { writes++; throw new FsError('EPIPE'); } },
  });
  assert.equal(result.exitCode, 141);
  assert.equal(writes, 1);
  assert.equal(input.pulls(), 1);
  assert.equal(input.closes(), 1);
});

test('family fold does not flush its tail when a failing read cancels the command', async () => {
  const input = failingInput(encoder.encode('abc'));
  const controller = new AbortController(), reason = new Error('cancelled');
  const f = await fixture({
    [Symbol.asyncIterator]() {
      const cursor = input.source[Symbol.asyncIterator]();
      return { ...cursor, async next() {
        if (input.pulls() === 1) controller.abort(reason);
        return cursor.next();
      } };
    },
  });
  await assert.rejects(Promise.resolve(createFoldCommand(settings({})).execute({ ...f.context, signal: controller.signal })), error => error === reason);
  assert.deepEqual(f.stdout, []);
  assert.deepEqual(f.stderr, []);
  assert.equal(input.closes(), 1);
});


test('family fold waits for recovered output before diagnosing or opening the next file', async () => {
  const input = failingInput(encoder.encode('abc'));
  const f = await fixture(input.source, ['/bad', '/ok']);
  const events: string[] = [];
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void;
  const writing = new Promise<void>(resolve => { started = resolve; });
  const fs = await nativeSource(['/bad', '/ok'], path => {
    events.push(path);
    return path === '/bad' ? input.source : (async function* () { yield encoder.encode('xy'); })();
  });
  const running = createFoldCommand(settings({})).execute({ ...f.context, fs,
    stdout: { async write(bytes) {
      events.push(new TextDecoder().decode(bytes));
      if (events.length === 2) { started(); await blocked; }
    } },
    stderr: { async write() { events.push('diagnostic'); } },
  });
  try {
    await writing;
    assert.deepEqual(events, ['/bad', 'abc']);
    assert.equal(input.pulls(), 2);
  } finally { release(); }
  assert.equal((await running).exitCode, 1);
  assert.deepEqual(events, ['/bad', 'abc', 'diagnostic', '/ok', 'xy']);
});
