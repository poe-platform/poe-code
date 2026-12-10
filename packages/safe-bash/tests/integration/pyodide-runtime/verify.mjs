import { delayedFileSystem } from './public-runtime-fixture.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile, PythonFileSystem, PythonStatTranslator } from '@poe-code/safe-fs/core';

const delay = Number(process.argv[2] ?? 1);
const tracked = delayedFileSystem(createMemoryFuseFileSystem(), 0);
const fs = tracked.fs;
const metadata = new PythonStatTranslator();
const filesystem = new PythonFileSystem(fs, { cwd: '/work' });
await mkdirFusePath(fs, '/work');
await mkdirFusePath(fs, '/tmp');
await writeFuseFile(fs, '/work/ordinary.py', await readFile(new URL('./ordinary.py', import.meta.url)));
await writeFuseFile(fs, '/work/localmod.py', new TextEncoder().encode('VALUE = 42\n'));
const shared = new SharedArrayBuffer(1024 * 1024);
const control = new Int32Array(shared, 0, 2);
const bytes = new Uint8Array(shared, 8);
const output = [];
const calls = [];
const pending = new Set();
let deadline;
let fail;
const worker = new Worker(new URL('./worker.mjs', import.meta.url), { workerData: { shared } });
worker.on('message', ({ op, args }) => {
  if (!op || op === 'done') return;
  const service = (async () => {
  calls.push(op);
  let status = 1;
  let result;
  try {
    // Deliberate asynchronous backend work on the parent, never the blocked worker.
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
    if (op === 'stdout' || op === 'stderr') { output.push(new TextDecoder().decode(Uint8Array.from(args[0]))); result = args[0].length; }
    else if (op === 'stdin') result = [];
    else {
      result = await filesystem.dispatch({ op, args });
      if (['stat', 'lstat', 'fstat'].includes(op)) result = metadata.translate(result);
      if (result instanceof Uint8Array) result = Array.from(result);
    }
  } catch (error) { status = 2; result = { code: error.code, message: error.message }; }
  const data = new TextEncoder().encode(JSON.stringify(result ?? null));
  if (data.length > bytes.length) throw new Error('RPC reply exceeded shared buffer');
  bytes.set(data); Atomics.store(control, 1, data.length); Atomics.store(control, 0, status); Atomics.notify(control, 0);
  })();
  pending.add(service);
  service.catch(error => { fail?.(error); return worker.terminate(); }).finally(() => pending.delete(service));
});
try {
  const result = await new Promise((resolve, reject) => {
    fail = reject;
    worker.on('message', message => {
      if (message.type === 'error') reject(new Error(message.message));
      if (message.op === 'done') resolve(message);
    });
    worker.on('error', reject);
    deadline = setTimeout(() => reject(new Error('runtime experiment exceeded 30 seconds')), 30000);
    deadline.unref();
    worker.on('exit', code => { if (code) reject(new Error(`worker exited ${code}`)); });
  });
  assert.equal(result.version, '314.0.6');
  assert.equal(result.exitCode, 0, output.join(''));
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/data.bin')), 'abXYef');
  assert.equal(tracked.handles.size, 0);
  console.log(JSON.stringify({ version: result.version, node: process.version, backendDelayMs: delay, operations: calls.length, operationNames: [...new Set(calls)], assertions: result.assertions }));
} finally { clearTimeout(deadline); await worker.terminate(); await Promise.allSettled([...pending]); await filesystem.close(); }
