import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { createPythonCommands } from './index.js';

async function run(source: string, overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work');
  let stdout = '', stderr = '';
  try {
    const result = await createPythonCommands()[0]!.execute({
      command: 'python', args: ['-c', source],
      cwd: '/work', env: {}, fs, signal: new AbortController().signal,
      stdin: toByteSource(''), stdinIsDefault: true,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      ...overrides,
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test('default Python starts and joins a thread sharing guest state', async () => {
  const result = await run(`import threading
values = []
def compute():
 values.append(sum(range(100)))
 print('done')
t = threading.Thread(target=compute)
t.start()
t.join()
assert not t.is_alive()
assert values == [4950]
print(sum(range(100)))`);
  assert.deepEqual(result, { exitCode: 0, stdout: 'done\n4950\n', stderr: '' });
});

test('guest threads make progress across CPU loops, waits, joins and thread-local state', async () => {
  const result = await run(`import threading, time
ready = threading.Event()
release = threading.Event()
local = threading.local()
local.value = 'parent'
values = []
def child():
 local.value = 'child'
 ready.set()
 while not release.is_set(): pass
 values.append(local.value)
t = threading.Thread(target=child)
t.start()
assert ready.wait(1)
t.join(0.002)
assert t.is_alive()
release.set()
t.join()
assert values == ['child'] and local.value == 'parent'
# A blocked thread must not force the only runnable thread to wait for the GIL.
gate = threading.Event()
t = threading.Thread(target=gate.wait)
t.start()
until = time.monotonic() + 0.02
while time.monotonic() < until: pass
gate.set()
t.join()
print('progress')`);
  assert.deepEqual(result, { exitCode: 0, stdout: 'progress\n', stderr: '' });
});

test('guest thread slots are bounded, reusable and preserve locks and exception hooks', async () => {
  const result = await run(`import threading
gate = threading.Event()
threads = [threading.Thread(target=gate.wait) for _ in range(16)]
for thread in threads: thread.start()
try: threading.Thread(target=lambda: None).start()
except RuntimeError: pass
else: raise AssertionError('thread limit ignored')
gate.set()
for thread in threads: thread.join()
lock = threading.Lock()
values = []
def append(number):
 with lock: values.append(number)
for number in range(32):
 thread = threading.Thread(target=append, args=(number,))
 thread.start()
 thread.join()
assert values == list(range(32))
errors = []
threading.excepthook = lambda args: errors.append(str(args.exc_value))
def fail(): raise ValueError('child failure')
thread = threading.Thread(target=fail)
thread.start()
thread.join()
assert errors == ['child failure']
print('bounded')`);
  assert.deepEqual(result, { exitCode: 0, stdout: 'bounded\n', stderr: '' });
});

test('cancellation retires an invocation with a running guest thread', async () => {
  const controller = new AbortController(), reason = new Error('cancel guest thread');
  let started = false;
  await assert.rejects(run(`import threading
def spin():
 print('started', flush=True)
 while True: pass
thread = threading.Thread(target=spin)
thread.start()
thread.join()`, {
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
    stdout: { async write() { started = true; setTimeout(() => controller.abort(reason), 20); } },
  }), error => error === reason);
  assert.equal(started, true);
  assert.deepEqual(await run('print(42)'), { exitCode: 0, stdout: '42\n', stderr: '' });
});

test('asyncio wakes when a guest thread completes its work', async () => {
  const result = await run(`import asyncio, threading, time
async def main():
 loop = asyncio.get_running_loop()
 result = loop.create_future()
 def compute():
  time.sleep(0.005)
  loop.call_soon_threadsafe(result.set_result, sum(range(100)))
 thread = threading.Thread(target=compute)
 thread.start()
 value = await result
 thread.join()
 return value
print(asyncio.run(main()))`, { signal: AbortSignal.timeout(5000) });
  assert.deepEqual(result, { exitCode: 0, stdout: '4950\n', stderr: '' });
});
