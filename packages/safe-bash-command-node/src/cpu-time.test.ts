import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';
import { createNodeCommand as createPublicNodeCommand } from './commands/node/index.js';
import { createNodeCommand as createPortableNodeCommand } from './commands/node/browser.js';

async function fixture(t: TestContext) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, '/data', new TextEncoder().encode('export default 42;'));
  let stdout = '', stderr = '';
  return {
    context: {
      command: 'node', args: ['-e', ''], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    },
    stdout: () => stdout, stderr: () => stderr,
  };
}

for (const [entrypoint, factory] of Object.entries({ embedded: createNodeCommand, public: createPublicNodeCommand, portable: createPortableNodeCommand })) {
  for (const source of [
    `console.log(require('fs').readFileSync('/data', 'utf8'));`,
    `require('fs/promises').readFile('/data', 'utf8').then(console.log);`,
    `import('/data').then(value => console.log(value.default));`,
  ]) test(`${entrypoint}: trusted filesystem waits do not consume active time: ${source}`, async t => {
    const f = await fixture(t);
    let now = 0, reads = 0;
    t.mock.method(performance, 'now', () => now);
    const read = f.context.fs.read;
    t.mock.method(f.context.fs, 'read', async (...args: Parameters<typeof read>) => {
      await Promise.resolve();
      now += 100; // Controlled host wait exceeds the entire active budget.
      reads++;
      return read(...args);
    });
    const result = await factory({ limits: { cpuTimeMs: 10, timeoutMs: 5000 } }).execute({
      ...f.context, args: ['-e', source],
    });
    assert.equal(result.exitCode, 0, f.stderr());
    assert.ok(reads > 0);
    assert.equal(f.stdout(), source.startsWith('import') ? '42\n' : 'export default 42;\n');
  });
}

for (const source of [
  `console.log('armed'); try { while (true) {} } catch {} console.log('escaped');`,
  `setImmediate(() => { console.log('armed'); while (true) {} });`,
  `process.on('exit', () => { console.log('armed'); while (true) {} });`,
]) test(`active time interrupts pure guest loops independently of wall time: ${source}`, async t => {
  const f = await fixture(t);
  let now = 0;
  t.mock.method(performance, 'now', () => f.stdout() ? ++now : 0);
  const result = await createNodeCommand({ limits: { cpuTimeMs: 10, timeoutMs: 5000 } }).execute({
    ...f.context, args: ['-e', source],
  });
  assert.equal(result.exitCode, 1);
  assert.equal(f.stdout(), 'armed\n');
  assert.equal(f.stderr(), 'node: Node active execution time limit exceeded\n');
});

test('repeated awaited reads cannot reset consumed execution time', async t => {
  const f = await fixture(t);
  let now = 0, reads = 0;
  t.mock.method(performance, 'now', () => ++now);
  const read = f.context.fs.read;
  t.mock.method(f.context.fs, 'read', async (...args: Parameters<typeof read>) => {
    await Promise.resolve();
    now += 100;
    reads++;
    return read(...args);
  });
  const result = await createNodeCommand({ limits: { cpuTimeMs: 80, timeoutMs: 5000 } }).execute({
    ...f.context, args: ['-e', `for (let i = 0; i < 100; i++) { try { require('fs').readFileSync('/data'); } catch {} }`],
  });
  assert.equal(result.exitCode, 1);
  assert.ok(reads > 1 && reads < 100, `completed ${reads} reads`);
  assert.equal(f.stderr(), 'node: Node active execution time limit exceeded\n');
});

test('a caught filesystem failure resumes active accounting', async t => {
  const f = await fixture(t);
  let now = 0, failed = false;
  t.mock.method(performance, 'now', () => failed ? ++now : now);
  t.mock.method(f.context.fs, 'read', async () => {
    await Promise.resolve();
    now += 100;
    failed = true;
    throw new Error('read failed');
  });
  const result = await createNodeCommand({ limits: { cpuTimeMs: 10, timeoutMs: 5000 } }).execute({
    ...f.context, args: ['-e', `try { require('fs').readFileSync('/data'); } catch {} while (true) {}`],
  });
  assert.equal(result.exitCode, 1);
  assert.ok(failed);
  assert.equal(f.stderr(), 'node: Node active execution time limit exceeded\n');
});

for (const cancel of [false, true]) test(`${cancel ? 'caller cancellation' : 'wall-clock deadline'} still aborts during a filesystem wait`, async t => {
  const f = await fixture(t);
  const controller = new AbortController();
  const reason = new Error('caller cancelled');
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  t.mock.method(performance, 'now', () => 0);
  t.mock.method(f.context.fs, 'read', async (...args: Parameters<typeof f.context.fs.read>) => {
    const signal = args[4]!.signal!;
    return new Promise<Uint8Array>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      if (cancel) controller.abort(reason);
      else t.mock.timers.tick(50);
    });
  });
  const execution = Promise.resolve(createNodeCommand({ limits: { cpuTimeMs: 10, timeoutMs: 50 } }).execute({
    ...f.context, signal: controller.signal, args: ['-e', `require('fs').readFileSync('/data');`],
  }));
  if (cancel) await assert.rejects(execution, error => error === reason);
  else {
    assert.equal((await execution).exitCode, 1);
    assert.equal(f.stderr(), 'node: Node execution deadline exceeded\n');
  }
});

for (const [limits, source, message] of [
  [{ operations: 3 }, `for (let i = 0; i < 10; i++) { try { require('fs').readFileSync('/data'); } catch {} }`, 'operations limit exceeded'],
  [{ outputBytes: 100 }, `try { console.log('x'.repeat(101)); } catch {}`, 'output limit exceeded'],
  [{ memoryBytes: 16 * 1024 * 1024 }, `const a = []; while (true) a.push(new Array(100000).fill(42));`, 'out of memory'],
] as const) test(`active budget preserves ${message}`, async t => {
  const f = await fixture(t);
  t.mock.method(performance, 'now', () => 0);
  const result = await createNodeCommand({ limits: { ...limits, cpuTimeMs: 10, timeoutMs: 5000 } }).execute({
    ...f.context, args: ['-e', source],
  });
  assert.equal(result.exitCode, 1);
  assert.ok(f.stderr().includes(message), f.stderr());
});

test('explicit active time must be a positive safe integer or Infinity', () => {
  assert.doesNotThrow(() => createNodeCommand({ limits: { cpuTimeMs: Infinity } }));
  for (const cpuTimeMs of [0, -1, NaN, -Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => createNodeCommand({ limits: { cpuTimeMs } }), /Invalid node limit: cpuTimeMs/);
  }
});

test('host turns during CPU work do not consume the active budget or reorder guest callbacks', async t => {
  const f = await fixture(t);
  let now = 0, yields = 0;
  t.mock.method(performance, 'now', () => f.stdout() ? ++now : now);
  const schedule = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (...args: Parameters<typeof setTimeout>) => {
    if (args[1] !== 0) return schedule(...args);
    return schedule(() => { now += 10000; yields++; args[0](...args.slice(2)); }, 0);
  });
  const result = await createNodeCommand({ limits: { cpuTimeMs: 1000, timeoutMs: 5000 } }).execute({
    ...f.context, args: ['-e', `
      console.log('ready');
      setTimeout(() => console.log('timer'), 1);
      Promise.resolve().then(() => console.log('promise'));
      process.nextTick(() => console.log('tick'));
      let sum = 0;
      for (let i = 0; i < 200000; i++) sum += i;
      console.log(sum);
    `],
  });
  assert.equal(result.exitCode, 0, f.stderr());
  assert.ok(yields > 0, 'CPU work must service host turns');
  assert.equal(f.stdout(), 'ready\n19999900000\ntick\npromise\ntimer\n');
});
