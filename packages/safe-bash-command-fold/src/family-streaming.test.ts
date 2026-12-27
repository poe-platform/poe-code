import assert from 'node:assert/strict';
import { createHook } from 'node:async_hooks';
import { test } from 'node:test';
import { createCommandArguments, type CommandContext } from 'safe-bash-contracts/command';
import { settings, type StreamInspectionLimits } from 'safe-bash-text-stream-engine/stream-inspection/shared';
import { createFoldCommand } from './family.js';

async function run(input: Uint8Array, chunks: readonly number[], limits: Partial<StreamInspectionLimits> = {}, args = ['-sw7']) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = {
    command: 'fold', ...createCommandArguments(args), cwd: '/', env: { LC_ALL: 'C.UTF-8' },
    fs: {} as CommandContext['fs'], signal: new AbortController().signal,
    stdin: (async function* () {
      let offset = 0;
      for (const size of chunks) { yield input.subarray(offset, offset + size); offset += size; }
      if (offset < input.length) yield input.subarray(offset);
    })(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  };
  const result = await createFoldCommand(settings({ limits })).execute(context);
  return { exitCode: result.exitCode, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) };
}

test('ordinary Unicode glyphs do not allocate a promise for each byte or glyph', async () => {
  const input = Buffer.from('界🙂é '.repeat(128));
  let promises = 0;
  const hook = createHook({ init(_id, type) { if (type === 'PROMISE') promises++; } });
  hook.enable();
  try {
    const result = await run(input, [], {}, ['-w65535']);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.stdout, input);
    assert.equal(result.stderr.length, 0);
  } finally { hook.disable(); }
  assert.ok(promises < 300, `Expected I/O promises only for an unwrapped chunk, got ${promises}`);
});

test('every UTF-8 split preserves wide, combining, blank and malformed bytes', async () => {
  const input = Buffer.concat([Buffer.from('a界🙂 é\u2003bc\tX\bY\rZ\n'), Buffer.from([0xe0, 0x80, 0x61, 0xf0, 0x9f, 0x99, 0xff, 0xc2])]);
  const expected = await run(input, []);
  assert.equal(expected.exitCode, 0);
  for (let split = 1; split < input.length; split++) assert.deepEqual(await run(input, [split]), expected);
  assert.deepEqual(await run(input, Array(input.length).fill(1)), expected);
});

for (const limits of [{ maxSteps: 45 }, { maxRecordBytes: 5 }, { maxOutputBytes: 5 }, { maxInputBytes: 5 }]) {
  test(`Unicode stream enforces ${JSON.stringify(limits)}`, async () => {
    const result = await run(Buffer.from('界🙂 é '.repeat(8)), [], limits);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr.toString(), /limit exceeded/);
  });
}
