import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test, { type TestContext } from 'node:test';
import type { CommandContext } from 'safe-bash-contracts';
import type { PythonHostValue } from './host-capabilities.js';
import { createPythonSubprocessCapability } from './subprocess-capability.js';

function setup(t: TestContext, invoke: NonNullable<CommandContext['invoke']>) {
  const owner = new AbortController();
  const fs = createMemoryFuseFileSystem();
  let reserved = 0, peak = 0, reservations = 0, releases = 0;
  const context = {
    command:'python', args:[], signal:owner.signal, cwd:'/', env:{PATH:'/bin'}, executionScope:{}, invoke,
    commandDiscovery:{isExecutable:(path:string) => path === '/bin/tool'}, fs,
    stdin:{async *[Symbol.asyncIterator]() {}}, stdout:{async write() {}}, stderr:{async write() {}},
    memoryBudget:{reserve(bytes:number) {
      reserved += bytes;
      peak = Math.max(peak,reserved);
      reservations++;
      return () => { reserved -= bytes; releases++; };
    }},
  } as CommandContext;
  const capability = createPythonSubprocessCapability(context,{maxChildren:1,maxTransferBytes:16});
  const deadline = setTimeout(() => owner.abort(new Error('subprocess cleanup deadline exceeded')),1000);
  t.after(async () => {
    clearTimeout(deadline);
    owner.abort(new Error('test finished'));
    await capability.close!();
    await fs.destroy();
    assert.equal(reserved,0);
    assert.equal(reservations,releases);
    assert.equal(getEventListeners(owner.signal,'abort').length,0);
  });
  return {owner,capability,
    call:(value:PythonHostValue, signal=owner.signal) => capability.call!(value,{signal}) as Promise<any>,
    memory:() => ({reserved,peak,reservations,releases}),
  };
}

for (const stream of ['stdout','stderr'] as const) {
  test(`kill returns before draining a child blocked on full ${stream}`, {timeout:2000}, async t => {
    let blocked!: () => void;
    const writing = new Promise<void>(resolve => { blocked = resolve; });
    let finished = false;
    const {call,owner,memory} = setup(t,async (_name,_args,options) => {
      try {
        await options![stream]!.write(new Uint8Array(16).fill(1));
        blocked();
        await options![stream]!.write(new Uint8Array(16).fill(2));
        return {exitCode:0};
      } finally { finished = true; }
    });
    const {pid} = await call({op:'spawn',argv:['tool'],[stream]:'pipe'});
    await writing;
    assert.equal(finished,false,'the second write must still be blocked');
    assert.equal((await call({op:'wait',pid,timeoutMs:0})).timeout,true);
    await call({op:'signal',pid,signal:9});
    const output:number[] = [];
    for (;;) {
      const reply = await call({op:'exchange',pid,eof:true});
      output.push(...reply[stream]);
      if (reply.done) { assert.equal(reply.returncode,-9); break; }
    }
    assert.ok(output.length >= 16 && output.length <= 32);
    assert.deepEqual(output.slice(0,16),Array(16).fill(1));
    assert.equal(finished,true);
    await call({op:'release',pid});
    assert.equal(memory().reserved,0);
    assert.equal(getEventListeners(owner.signal,'abort').length,1);
  });
}

test('owner close joins blocked writers and returns reservations without a cleanup error', {timeout:2000}, async t => {
  let blocked!: () => void;
  const ready = new Promise<void>(resolve => { blocked = resolve; });
  let finished = false;
  const {call,capability,memory} = setup(t,async (_name,_args,options) => {
    try {
      await options!.stdout!.write(new Uint8Array(16));
      blocked();
      await options!.stdout!.write(new Uint8Array(16));
      return {exitCode:0};
    } finally { finished = true; }
  });
  await call({op:'spawn',argv:['tool'],stdout:'pipe'});
  await ready;
  assert.equal(finished,false);
  await capability.close!();
  assert.equal(finished,true);
  assert.equal(memory().reserved,0);
  await capability.close!();
});

test('parent termination retires simultaneous blocked input and output writes', {timeout:2000}, async t => {
  let blocked!: () => void;
  const ready = new Promise<void>(resolve => { blocked = resolve; });
  let finished = false;
  const {call,capability,owner,memory} = setup(t,async (_name,_args,options) => {
    try {
      await options!.stdout!.write(new Uint8Array(16));
      await options!.stderr!.write(new Uint8Array(16));
      blocked();
      await Promise.all([options!.stdout!.write(new Uint8Array(16)),options!.stderr!.write(new Uint8Array(16))]);
      return {exitCode:0};
    } finally { finished = true; }
  });
  const {pid} = await call({op:'spawn',argv:['tool'],stdin:'pipe',stdout:'pipe',stderr:'pipe'});
  await ready;
  assert.equal(await call({op:'write',pid,input:Array(16).fill(1)}),16);
  let writeFinished = false;
  const writing = call({op:'write',pid,input:Array(16).fill(2)}).finally(() => { writeFinished = true; });
  const reason = new Error('parent terminated');
  const rejected = assert.rejects(writing,error => error === reason);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(finished,false);
  assert.equal(writeFinished,false);
  owner.abort(reason);
  await rejected;
  await capability.close!();
  assert.equal(finished,true);
  assert.equal(memory().reserved,0);
  assert.equal(getEventListeners(owner.signal,'abort').length,0);
});

test('repeated timeout kill drain cycles restore child capacity, memory and abort listeners', {timeout:3000}, async t => {
  let launches = 0, finished = 0;
  const {call,owner,memory} = setup(t,async (_name,_args,options) => {
    launches++;
    try {
      await options!.stdout!.write(Uint8Array.of(42));
      await options!.stderr!.write(Uint8Array.of(43));
      await new Promise<void>(resolve => {
        options!.signal!.addEventListener('abort',() => resolve(),{once:true});
        if (options!.signal!.aborted) resolve();
      });
      options!.signal!.throwIfAborted();
      return {exitCode:0};
    } finally { finished++; }
  });
  for (let cycle=0;cycle<24;cycle++) {
    const {pid} = await call({op:'spawn',argv:['tool'],stdin:'pipe',stdout:'pipe',stderr:'pipe'});
    assert.equal(typeof pid,'number');
    assert.equal((await call({op:'spawn',argv:['tool']})).error.code,'EAGAIN');
    assert.deepEqual(await call({op:'wait',pid,timeoutMs:0}),{timeout:true});
    assert.equal((await call({op:'poll',pid})).returncode,null);
    await call({op:'signal',pid,signal:cycle % 2 ? 15 : 9});
    const stdout:number[] = [], stderr:number[] = [];
    for (;;) {
      const reply = await call({op:'exchange',pid,eof:true});
      stdout.push(...reply.stdout); stderr.push(...reply.stderr);
      if (reply.done) { assert.equal(reply.returncode,cycle % 2 ? -15 : -9); break; }
    }
    assert.deepEqual(stdout,[42]); assert.deepEqual(stderr,[43]);
    await call({op:'release',pid});
    assert.equal(finished,cycle+1);
    assert.equal(memory().reserved,0);
    assert.equal(getEventListeners(owner.signal,'abort').length,1);
  }
  assert.equal(launches,24);
  assert.deepEqual(memory(),{reserved:0,peak:128,reservations:24,releases:24});
});

test('cancelling a blocked input call then releasing its child restores capacity', {timeout:2000}, async t => {
  let finished = 0;
  const {call,owner,memory} = setup(t,async (_name,_args,options) => {
    try {
      await new Promise<void>(resolve => {
        options!.signal!.addEventListener('abort',() => resolve(),{once:true});
        if (options!.signal!.aborted) resolve();
      });
      options!.signal!.throwIfAborted();
      return {exitCode:0};
    } finally { finished++; }
  });
  for (let cycle=0;cycle<12;cycle++) {
    const {pid} = await call({op:'spawn',argv:['tool'],stdin:'pipe'});
    await call({op:'write',pid,input:Array(16).fill(1)});
    const controller = new AbortController();
    const reason = new Error('host write cancelled');
    const writing = call({op:'write',pid,input:Array(16).fill(2)},controller.signal);
    const rejected = assert.rejects(writing,error => error === reason);
    controller.abort(reason);
    await rejected;
    await call({op:'release',pid});
    assert.equal(finished,cycle+1);
    assert.equal(memory().reserved,0);
    assert.equal(getEventListeners(controller.signal,'abort').length,0);
    assert.equal(getEventListeners(owner.signal,'abort').length,1);
  }
});
