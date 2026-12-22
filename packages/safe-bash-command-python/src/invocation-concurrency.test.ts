import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { CommandContext } from 'safe-bash-contracts';
import { createPythonShellCapability } from './shell-capability.js';
import { createPythonSubprocessCapability } from './subprocess-capability.js';

function setup(subprocessFirst = false, maximum = 2, scope = {}) {
  const controller = new AbortController();
  const fs = createMemoryFuseFileSystem();
  const launches: string[] = [];
  const held = new Map<string, () => void>();
  const context = { command:'python', args:[], signal:controller.signal, cwd:'/', env:{PATH:'/bin'}, executionScope:scope,
    commandDiscovery:{isExecutable:() => true}, fs,
    stdin:{async *[Symbol.asyncIterator]() {}}, stdout:{async write() {}}, stderr:{async write() {}},
    async invoke(_name, args, options) {
      const name = args[0]!;
      launches.push(name);
      if (name === 'fail') throw new Error('launch failed');
      if (name === 'stream') await options!.stdout!.write(Uint8Array.of(42));
      else if (['first','second','held'].includes(name)) await new Promise<void>(resolve => {
        held.set(name, resolve);
        options!.signal!.addEventListener('abort', () => resolve(), {once:true});
      });
      return {exitCode:0};
    },
  } as CommandContext;
  const subprocess = subprocessFirst ? createPythonSubprocessCapability(context, {maxChildren:2}) : undefined;
  const shell = createPythonShellCapability(context, {maxConcurrentCalls:maximum});
  const children = subprocess ?? createPythonSubprocessCapability(context, {maxChildren:2});
  const child = (value:any) => children.call!(value, {signal:controller.signal}) as Promise<any>;
  return {context, shell, child, launches, held,
    run:(name:string) => shell.call!({argv:['tool',name]}, {signal:controller.signal}),
    spawn:(name:string) => child({op:'spawn',argv:['tool',name]}),
    async close() {
      for (const release of held.values()) release();
      await children.close!();
      await fs.destroy();
    },
  };
}

for (const subprocessFirst of [false,true]) test(`shell and subprocess share invocation capacity; subprocess constructed first=${subprocessFirst}`, async () => {
  const fixture = setup(subprocessFirst);
  try {
    const {pid} = await fixture.spawn('first');
    const running = fixture.run('second');
    await assert.rejects(fixture.run('rejected'), /concurrency limit/);
    assert.deepEqual(await fixture.spawn('rejected'), {error:{code:'EAGAIN',message:'Python nested shell concurrency limit exceeded'}});
    assert.deepEqual(fixture.launches, ['first','second']);
    fixture.held.get('second')!();
    await running;
    assert.equal((await fixture.run('quick') as {exitCode:number}).exitCode, 0);
    await fixture.child({op:'release',pid});
    assert.equal(typeof (await fixture.spawn('quick')).pid, 'number');
  } finally { await fixture.close(); }
});

test('stream backpressure holds shared capacity until its command is cleaned up', async () => {
  const fixture = setup(false, 1);
  const stream = fixture.shell.stream!({argv:['tool','stream']}, {signal:fixture.context.signal})[Symbol.asyncIterator]();
  try {
    assert.deepEqual((await stream.next()).value, {type:'stdout',data:[42]});
    assert.equal((await fixture.spawn('rejected')).error.code, 'EAGAIN');
    assert.deepEqual(fixture.launches, ['stream']);
    await stream.return!();
    assert.equal(typeof (await fixture.spawn('quick')).pid, 'number');
  } finally { await stream.return!(); await fixture.close(); }
});

test('completed subprocesses retain capacity until pipe and process retirement', async () => {
  const fixture = setup(false, 1);
  try {
    const {pid} = await fixture.spawn('quick');
    await fixture.child({op:'wait',pid});
    await assert.rejects(fixture.run('rejected'), /concurrency limit/);
    await fixture.child({op:'release',pid});
    await fixture.run('quick');
  } finally { await fixture.close(); }
});

test('the two-child sublimit remains independent of larger invocation capacity', async () => {
  const fixture = setup(false, 3);
  try {
    await fixture.spawn('first');
    await fixture.spawn('second');
    assert.deepEqual(await fixture.spawn('rejected'), {error:{code:'EAGAIN',message:'Python subprocess child limit exceeded'}});
    await fixture.run('quick');
    assert.deepEqual(fixture.launches, ['first','second','quick']);
  } finally { await fixture.close(); }
});

test('failed shell calls and failed subprocess retirement restore capacity', async () => {
  const fixture = setup(false, 1);
  try {
    await assert.rejects(fixture.run('fail'), /launch failed/);
    const {pid} = await fixture.spawn('fail');
    await assert.rejects(fixture.child({op:'wait',pid}), /launch failed/);
    await assert.rejects(fixture.run('rejected'), /concurrency limit/);
    await fixture.child({op:'release',pid});
    await fixture.run('quick');
  } finally { await fixture.close(); }
});

test('distinct Python invocations sharing an execution scope have independent capacity', async () => {
  const scope = {};
  const first = setup(false, 1, scope), second = setup(true, 1, scope);
  try {
    await first.spawn('held');
    await second.run('quick');
    await assert.rejects(first.run('rejected'), /concurrency limit/);
  } finally { await first.close(); await second.close(); }
});

test('failed subprocess memory reservation does not consume invocation capacity', async () => {
  const fixture = setup(false, 1);
  Object.defineProperty(fixture.context, 'memoryBudget', {value:{reserve() {throw new Error('memory exhausted');}}});
  try {
    await assert.rejects(fixture.spawn('quick'), /memory exhausted/);
    await fixture.run('quick');
    assert.deepEqual(fixture.launches, ['quick']);
  } finally { await fixture.close(); }
});

test('concurrent subprocess admissions cannot overbook the shared invocation limit', async () => {
  const fixture = setup(true, 1);
  try {
    const results = await Promise.all([fixture.spawn('quick'),fixture.spawn('quick'),fixture.spawn('quick')]);
    assert.equal(results.filter(result => typeof result.pid === 'number').length,1);
    assert.equal(results.filter(result => result.error?.code === 'EAGAIN').length,2);
    assert.deepEqual(fixture.launches,['quick']);
  } finally { await fixture.close(); }
});

for (const retirement of ['release','owner close']) test(`subprocess ${retirement} holds capacity while invocation cleanup is pending`, async () => {
  const fixture = setup(false, 1);
  const invoke = fixture.context.invoke;
  let finish!: () => void, aborted!: () => void;
  const cleaning = new Promise<void>(resolve => {aborted=resolve;});
  const cleaned = new Promise<void>(resolve => {finish=resolve;});
  Object.defineProperty(fixture.context, 'invoke', {configurable:true,value:async (_name:unknown, _args:unknown, options:any) => {
    await new Promise<void>(resolve => options.signal.addEventListener('abort', () => {aborted();resolve();}, {once:true}));
    await cleaned;
    return {exitCode:0};
  }});
  const {pid} = await fixture.spawn('held');
  const retiring = retirement === 'release' ? fixture.child({op:'release',pid}) : fixture.close();
  try {
    await cleaning;
    await assert.rejects(fixture.run('rejected'), /concurrency limit/);
    finish();
    await retiring;
    Object.defineProperty(fixture.context, 'invoke', {value:invoke});
    await fixture.run('quick');
  } finally { finish(); await retiring; if (retirement === 'release') await fixture.close(); }
});
