import assert from 'node:assert/strict';
import test from 'node:test';
import type { CommandContext } from 'safe-bash-contracts';
import { createSoxiCommand } from './index.js';

// SoX 14.4.2 succeeds for no arguments. Keep the compact supported-option
// recording shared by implicit usage and both explicit help spellings.
const usage = 'Usage: soxi [-V[level]] [-T] [-t|-r|-c|-s|-d|-D|-b|-B|-p|-e|-a] FILE...\n';

for (const args of [[], ['--help'], ['-h']]) {
  test(`soxi ${args.join(' ')} prints usage without audio resources`, async () => {
    let stdout = '', stderr = '';
    const context = {
      command: 'soxi', args, cwd: '/', env: {}, signal: new AbortController().signal,
      get fs(): never { throw new Error('Usage must not access files'); },
      get stdin(): never { throw new Error('Usage must not open stdin'); },
      get memoryBudget(): never { throw new Error('Usage must not allocate audio buffers'); },
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } satisfies CommandContext;
    const result = await createSoxiCommand().execute(context);
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: usage, stderr: '' });
  });
}

test('soxi usage preserves output limits, cancellation and caller failures', async () => {
  let stdout = '', stderr = '';
  const controller = new AbortController();
  const context = {
    command: 'soxi', args: [], cwd: '/', env: {}, signal: controller.signal,
    get fs(): never { throw new Error('Usage must not access files'); },
    get stdin(): never { throw new Error('Usage must not open stdin'); },
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } satisfies CommandContext;
  assert.deepEqual(await createSoxiCommand({ limits: { maxOutputBytes: usage.length - 1 } }).execute(context), { exitCode: 1 });
  assert.equal(stdout, '');
  assert.equal(stderr, 'soxi: Media output limit exceeded\n');
  assert.deepEqual(await createSoxiCommand({ limits: { maxOutputBytes: usage.length } }).execute(context), { exitCode: 0 });
  assert.equal(stdout, usage);
  const failure = new Error('Caller refused output');
  await assert.rejects(async () => createSoxiCommand().execute(Object.assign(context, { stdout: { async write() { throw failure; } } })), error => error === failure);
  await assert.rejects(async () => createSoxiCommand().execute(Object.assign(context, { checkBudget() { throw failure; } })), error => error === failure);
  controller.abort(failure);
  await assert.rejects(async () => createSoxiCommand().execute(context), error => error === failure);
  assert.equal(stdout, usage);
});
