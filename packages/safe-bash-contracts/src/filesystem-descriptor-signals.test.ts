import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
import {openCommandFile} from './filesystem-descriptor.js';

test('descriptor operations reuse cancellation composition for repeated and alternating callers',async()=>{
 const memory=createMemoryFuseFileSystem();await writeFuseFile(memory, '/file',new Uint8Array());
 let observed: AbortSignal;
 const fs = new Proxy(memory, { get(target, key) {
  if (key === 'getattr') return async (...args: Parameters<typeof target.getattr>) => {
   if (args[1] !== undefined) observed = args[2]!.signal!;
   return target.getattr(...args);
  };
  const value = Reflect.get(target, key);
  return typeof value === 'function' ? value.bind(target) : value;
 } });
 const owner = new AbortController(), first = new AbortController(), second = new AbortController();
 const descriptor = await openCommandFile({ fs, signal: owner.signal }, '/file', { access: 'read', flag: 'r' });
 const observe = async (signal: AbortSignal) => {
  await descriptor.getattr({ signal });
  return observed;
 };
 try {
  const original = await observe(first.signal);
  assert.equal(await observe(first.signal), original);
  const alternate = await observe(second.signal);
  assert.equal(await observe(first.signal), original);
  assert.equal(await observe(second.signal), alternate);
  const third = await observe(new AbortController().signal);
  const renewed = await observe(first.signal);
  first.abort('caller stopped');
  assert.equal(original.aborted, false);
  assert.equal(renewed.reason, 'caller stopped');
  assert.equal(third.aborted, false);
  owner.abort('owner stopped');
  assert.equal(third.reason, 'owner stopped');
 } finally { await descriptor.release(); }
});

for (const source of ['owner', 'request', 'caller'] as const) {
 test(`released descriptor detaches owned signals from ${source} cancellation`, async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, '/file', new Uint8Array());
  const observed = new Set<AbortSignal>();
  const fs = new Proxy(memory, { get(target, key) {
   if (key === 'lookup') return async (...args: Parameters<typeof target.lookup>) => {
    observed.add(args[2]!.signal!);
    return target.lookup(...args);
   };
   if (key === 'getattr') return async (...args: Parameters<typeof target.getattr>) => {
    observed.add(args[2]!.signal!);
    return target.getattr(...args);
   };
   const value = Reflect.get(target, key);
   return typeof value === 'function' ? value.bind(target) : value;
  } });
  const controllers = { owner: new AbortController(), request: new AbortController(), caller: new AbortController() };
  const descriptor = await openCommandFile({ fs, signal: controllers.owner.signal }, '/file', {
   access: 'read', flag: 'r', signal: controllers.request.signal,
  });
  try {
   await descriptor.getattr();
   await descriptor.getattr({ signal: controllers.caller.signal });
  } finally {
   await descriptor.release();
  }
  assert.ok(observed.size >= 3, 'observe acquisition, scope, and caller signals');
  for (const signal of observed) assert.equal(signal.aborted, false);
  controllers[source].abort('after release');
  for (const signal of observed) assert.equal(signal.aborted, false, 'released signals must no longer follow their sources');
 });
}

for (const source of ['owner', 'request'] as const) {
 test(`failed descriptor acquisition detaches its signal from ${source} cancellation`, async () => {
  const memory = createMemoryFuseFileSystem();
  let acquisitionSignal: AbortSignal | undefined;
  const failure = new Error('lookup failed');
  const fs = new Proxy(memory, { get(target, key) {
   if (key === 'lookup') return async (...args: Parameters<typeof target.lookup>) => {
    acquisitionSignal = args[2]!.signal!;
    throw failure;
   };
   const value = Reflect.get(target, key);
   return typeof value === 'function' ? value.bind(target) : value;
  } });
  const controllers = { owner: new AbortController(), request: new AbortController() };
  await assert.rejects(openCommandFile({ fs, signal: controllers.owner.signal }, '/file', {
   access: 'read', flag: 'r', signal: controllers.request.signal,
  }), error => error === failure);
  assert.ok(acquisitionSignal);
  assert.equal(acquisitionSignal.aborted, false);
  controllers[source].abort('after failed acquisition');
  assert.equal(acquisitionSignal.aborted, false, 'failed acquisition must no longer follow its sources');
 });
}
