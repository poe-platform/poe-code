import assert from 'node:assert/strict';
import test from 'node:test';
import type { CommandContext } from 'safe-bash-contracts';
import { createSoxCommand } from './index.js';

// Both recorded SoX 14.4.2 builds reject these flags with status 1, a getopt
// warning on stderr and inspection usage on stdout. Keep our compact usage.
const usage = 'Usage: soxi [-V[level]] [-T] [-t|-r|-c|-s|-d|-D|-b|-B|-p|-e|-a] FILE...\n';

for (const [args, stderr] of [
  [['--i', '-h'], "sox WARN getopt: option `h' not recognized\n"],
  [['--i', '--help'], "sox WARN getopt: option `-' not recognized\n"],
  [['--info', '--help', '-'], "sox WARN getopt: option `-' not recognized\n"]
] as const) {
  test(`sox ${args.join(' ')} rejects help without audio resources`, async () => {
    let output = '', diagnostic = '';
    const context = {
      command: 'sox', args: [...args], cwd: '/', env: {}, signal: new AbortController().signal,
      get fs(): never { throw new Error('Usage must not access files'); },
      get stdin(): never { throw new Error('Usage must not open stdin'); },
      get memoryBudget(): never { throw new Error('Usage must not allocate audio buffers'); },
      stdout: { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } }
    } satisfies CommandContext;
    const result = await createSoxCommand().execute(context);
    assert.deepEqual({ ...result, stdout: output, stderr: diagnostic }, { exitCode: 1, stdout: usage, stderr });
  });
}

test('inspection usage counts both output channels and propagates caller failures', async () => {
  let stdout = '', stderr = '';
  const controller = new AbortController();
  const context = {
    command: 'sox', args: ['--i', '-h'], cwd: '/', env: {}, signal: controller.signal,
    get fs(): never { throw new Error('Usage must not access files'); },
    get stdin(): never { throw new Error('Usage must not open stdin'); },
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } satisfies CommandContext;
  const warning = "sox WARN getopt: option `h' not recognized\n";
  const maxOutputBytes = Buffer.byteLength(usage + warning);
  assert.deepEqual(await createSoxCommand({ limits: { maxOutputBytes: maxOutputBytes - 1 } }).execute(context), { exitCode: 1 });
  assert.equal(stdout, '');
  assert.equal(stderr, 'sox: Media output limit exceeded\n');
  stderr = '';
  assert.deepEqual(await createSoxCommand({ limits: { maxOutputBytes, maxOpenFiles: 1 } }).execute(context), { exitCode: 1 });
  assert.equal(stdout, usage);
  assert.equal(stderr, warning);
  const failure = new Error('Caller refused output');
  for (const channel of ['stdout', 'stderr'] as const) {
    const output = context[channel];
    context[channel] = { async write() { throw failure; } };
    await assert.rejects(async () => createSoxCommand().execute(context), error => error === failure);
    context[channel] = output;
  }
  await assert.rejects(async () => createSoxCommand().execute(Object.assign(context, { checkBudget() { throw failure; } })), error => error === failure);
  controller.abort(failure);
  await assert.rejects(async () => createSoxCommand().execute(context), error => error === failure);
});
