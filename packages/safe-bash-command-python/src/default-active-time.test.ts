import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { createPythonCommands } from './index.js';

async function fixture(t: TestContext, source: string) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, '/data', new TextEncoder().encode('42'));
  let stdout = '', stderr = '';
  const context: CommandContext = {
    command: 'python3', args: ['-u', '-c', source], cwd: '/', env: {}, fs,
    stdin: toByteSource(''), stdinIsDefault: true, signal: AbortSignal.timeout(7_200_000),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, async run() { return { ...await createPythonCommands()[1]!.execute(context), stdout, stderr }; } };
}

for (const [name, source] of [
  ['CPU with tracing disabled', 'import sys\nsys.settrace(None)\nprint("started")\nwhile True: pass'],
  ['asyncio sleep', 'import asyncio\nasync def main():\n print("started")\n await asyncio.sleep(3600)\nasyncio.run(main())'],
  ['asyncio without pending timers', 'import asyncio\nasync def main():\n print("started")\n await asyncio.Future()\nasyncio.run(main())'],
]) test(`default Python independently interrupts ${name} even when the outer timeout is two hours`, { timeout: 10_000 }, async t => {
  const f = await fixture(t, source!);
  const delay = setTimeout, cancel = clearTimeout;
  let advance: ReturnType<typeof setTimeout> | undefined;
  t.after(() => cancel(advance));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(performance, 'now', () => 0);
  const write = f.context.stdout.write.bind(f.context.stdout);
  f.context.stdout.write = async bytes => {
    await write(bytes);
    // Let the real worker leave stdout and enter its loop or wait before advancing
    // the independent host timer. No thirty-second sleep in this regression.
    advance ??= delay(() => t.mock.timers.tick(30_001), 20);
  };
  const result = await f.run();
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, 'started\n');
  assert.match(result.stderr, /active execution limit exceeded \(30 seconds\)/);
  assert.equal(f.context.signal.aborted, false);
});

for (const failure of [false, true]) test(`long canonical filesystem waits survive the active budget and resume after ${failure ? 'failure' : 'success'}`, async t => {
  const f = await fixture(t, `try:\n print(open('/data').read())\nexcept OSError:\n print('caught')\nprint('finished')`);
  let now = 0, reads = 0;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(performance, 'now', () => now);
  const read = f.context.fs.read;
  t.mock.method(f.context.fs, 'read', async (...args: Parameters<typeof read>) => {
    reads++;
    now += 120_000;
    t.mock.timers.tick(120_000);
    await Promise.resolve();
    if (failure) throw Object.assign(new Error('read failed'), { code: 'EIO' });
    return read(...args);
  });
  const result = await f.run();
  assert.ok(reads > 0);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, failure ? 'caught\nfinished\n' : '42\nfinished\n');
});

test('repeated filesystem requests do not replenish consumed active time', async t => {
  const f = await fixture(t, 'while True:\n try: open("/data").read()\n except OSError: pass');
  let now = 0, reads = 0;
  t.mock.method(performance, 'now', () => { now += 100; return now; });
  const read = f.context.fs.read;
  t.mock.method(f.context.fs, 'read', async (...args: Parameters<typeof read>) => {
    reads++; now += 120_000;
    return read(...args);
  });
  const result = await f.run();
  assert.ok(reads > 1 && reads < 100, String(reads));
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /active execution limit/);
});

test('external cancellation during suspended filesystem I/O retires acquired handles', async t => {
  const f = await fixture(t, 'print(open("/data").read())');
  const controller = new AbortController(), reason = new Error('cancel waiting read');
  const context = { ...f.context, signal: controller.signal };
  const handles = new Set<unknown>();
  const open = f.context.fs.open, release = f.context.fs.release;
  t.mock.method(f.context.fs, 'open', async (...args: Parameters<typeof open>) => {
    const handle = await open(...args); handles.add(handle); return handle;
  });
  t.mock.method(f.context.fs, 'release', async (...args: Parameters<typeof release>) => {
    handles.delete(args[1]); return release(...args);
  });
  t.mock.method(f.context.fs, 'read', async (...args: Parameters<typeof f.context.fs.read>) => {
    const signal = args[4]!.signal!;
    return new Promise<Uint8Array>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      controller.abort(reason);
    });
  });
  await assert.rejects(async () => createPythonCommands()[1]!.execute(context), error => error === reason);
  assert.equal(handles.size, 0);
});

for (const failure of [false, true]) test(`active timer resumes after a ${failure ? 'failed' : 'successful'} read`, { timeout: 10_000 }, async t => {
  const f = await fixture(t, 'try:\n open("/data").read()\nexcept OSError: pass\nprint("resumed")\nwhile True: pass');
  const delay = setTimeout, cancel = clearTimeout;
  let advance: ReturnType<typeof setTimeout> | undefined;
  t.after(() => cancel(advance));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const read = f.context.fs.read;
  t.mock.method(f.context.fs, 'read', async (...args: Parameters<typeof read>) => {
    now += 120_000; t.mock.timers.tick(120_000);
    if (failure) throw Object.assign(new Error('failed'), { code: 'EIO' });
    return read(...args);
  });
  const write = f.context.stdout.write.bind(f.context.stdout);
  f.context.stdout.write = async bytes => {
    await write(bytes);
    advance ??= delay(() => t.mock.timers.tick(30_001), 20);
  };
  const result = await f.run();
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, 'resumed\n');
  assert.match(result.stderr, /active execution limit/);
});

test('registered cleanup stops a running worker and can be called again', { timeout: 10_000 }, async t => {
  const f = await fixture(t, 'print("started")\nwhile True: pass');
  let cleanup: (() => void | Promise<void>) | undefined;
  const write = f.context.stdout.write.bind(f.context.stdout);
  const context: CommandContext = {
    ...f.context,
    registerCleanup: action => { cleanup = action; },
    stdout: { async write(bytes) { await write(bytes); setImmediate(() => { void cleanup?.(); }); } },
  };
  const result = await createPythonCommands()[1]!.execute(context);
  assert.equal(result.exitCode, 1);
  assert.ok(cleanup);
  await cleanup();
});

test('output backpressure does not suspend the active execution limit', async t => {
  const f = await fixture(t, 'print("started")\nprint("escaped")');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(performance, 'now', () => 0);
  const write = f.context.stdout.write.bind(f.context.stdout);
  f.context.stdout.write = async bytes => {
    await write(bytes);
    t.mock.timers.tick(30_001);
    await Promise.resolve();
  };
  const result = await f.run();
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, 'started');
  assert.match(result.stderr, /active execution limit/);
});
