import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { CommandContext } from 'safe-bash-contracts';
import { createPythonSubprocessCapability } from './subprocess-capability.js';

function setup(invoke: NonNullable<CommandContext['invoke']>) {
  const signal = new AbortController().signal;
  const context = {signal, cwd:'/', env:{PATH:'/bin'}, executionScope:{}, invoke,
    commandDiscovery:{isExecutable:(path:string) => path === '/bin/tool'},
    fs:createMemoryFuseFileSystem(), stdin:{async *[Symbol.asyncIterator]() {}},
    stdout:{async write() {}}, stderr:{async write() {}},
  } as unknown as CommandContext;
  const capability = createPythonSubprocessCapability(context, {maxChildren:2, maxTransferBytes:1024});
  return {capability, call:(value:any) => capability.call!(value, {signal}) as Promise<any>};
}

test('concurrent children poll separately and missing commands fail at launch', async () => {
  const releases: (() => void)[] = [];
  const {capability,call} = setup(async () => {
    await new Promise<void>(resolve => releases.push(resolve));
    return {exitCode:7};
  });
  assert.equal((await call({op:'spawn',argv:['missing']})).error.code, 'ENOENT');
  const first = await call({op:'spawn',argv:['tool']});
  const second = await call({op:'spawn',argv:['tool']});
  assert.notEqual(first.pid, second.pid);
  assert.equal((await call({op:'poll',pid:first.pid})).returncode,null);
  releases[1]!();
  assert.equal((await call({op:'wait',pid:second.pid})).returncode,7);
  assert.equal((await call({op:'poll',pid:first.pid})).returncode,null);
  releases[0]!();
  await capability.close!();
});

test('subprocess capacity returns a retryable launch error and admits a replacement after release', async () => {
  const {capability,call} = setup(async (_name,_args,options) => {
    await new Promise<void>(resolve => options!.signal!.addEventListener('abort',()=>resolve(),{once:true}));
    options!.signal!.throwIfAborted();
    return {exitCode:0};
  });
  try {
    const first = await call({op:'spawn',argv:['tool']});
    await call({op:'spawn',argv:['tool']});
    assert.deepEqual(await call({op:'spawn',argv:['tool']}), {
      error:{code:'EAGAIN',message:'Python subprocess child limit exceeded'},
    });
    await call({op:'signal',pid:first.pid,signal:9});
    await call({op:'wait',pid:first.pid});
    await call({op:'release',pid:first.pid});
    assert.equal(typeof (await call({op:'spawn',argv:['tool']})).pid,'number');
  } finally { await capability.close!(); }
});

test('concurrent cwd lookups cannot overbook subprocess child slots', async () => {
  const signal = new AbortController().signal;
  const fs = createMemoryFuseFileSystem();
  const getattr = fs.getattr.bind(fs);
  let entered!: () => void, resume!: () => void;
  const waiting = new Promise<void>(resolve => {entered=resolve;});
  const held = new Promise<void>(resolve => {resume=resolve;});
  let lookups = 0, launches = 0;
  const context = {command:'python',args:[],signal,cwd:'/',env:{PATH:'/bin'},executionScope:{},
    commandDiscovery:{isExecutable:()=>true},
    fs:{...fs,async getattr(...args:Parameters<typeof getattr>) {
      if (++lookups === 3) entered();
      await held;
      return getattr(...args);
    }},
    invoke:async (_name,_args,options) => {
      launches++;
      await new Promise<void>(resolve => options!.signal!.addEventListener('abort',()=>resolve(),{once:true}));
      options!.signal!.throwIfAborted();
      return {exitCode:0};
    },
    stdin:{async *[Symbol.asyncIterator]() {}},stdout:{async write() {}},stderr:{async write() {}},
  } as CommandContext;
  const capability = createPythonSubprocessCapability(context,{maxChildren:2});
  try {
    const pending = Array.from({length:3},()=>capability.call!({op:'spawn',argv:['tool']},{signal}));
    await waiting;
    resume();
    const results = await Promise.all(pending);
    assert.equal(launches,2);
    assert.deepEqual(results.filter(result => result !== null && typeof result === 'object' && 'error' in result),
      [{error:{code:'EAGAIN',message:'Python subprocess child limit exceeded'}}]);
  } finally { resume();await capability.close!();await fs.destroy(); }
});

test('exchange drains large bidirectional traffic while writes apply backpressure', async () => {
  const {capability,call} = setup(async (_command,_args,options) => {
    for await (const bytes of options!.stdin!) {
      await options!.stdout!.write(bytes);
      await options!.stderr!.write(bytes);
    }
    return {exitCode:0};
  });
  const {pid} = await call({op:'spawn',argv:['tool'],stdin:'pipe',stdout:'pipe',stderr:'pipe'});
  let sent=0, out=0, err=0;
  const size=1024*1024;
  for (;;) {
    const reply=await call({op:'exchange',pid,input:sent<size?Array(1024).fill(255):[],eof:sent===size});
    sent+=reply.written;
    out+=reply.stdout.length; err+=reply.stderr.length;
    if(reply.done) { assert.equal(reply.returncode,0); break; }
  }
  assert.equal(sent,size);assert.equal(out,size);assert.equal(err,size);
  await capability.close!();
});

test('timeout leaves the child alive for kill and drain; cleanup cancels forgotten children', async () => {
  let cancelled=0;
  const {capability,call}=setup(async (_command,_args,options) => {
    await options!.stdout!.write(Uint8Array.of(42));
    options!.signal!.throwIfAborted();
    await new Promise<void>(resolve => options!.signal!.addEventListener('abort',()=>{cancelled++;resolve();},{once:true}));
    options!.signal!.throwIfAborted();
    return {exitCode:0};
  });
  const {pid}=await call({op:'spawn',argv:['tool'],stdout:'pipe'});
  assert.equal((await call({op:'wait',pid,timeoutMs:1})).timeout,true);
  await call({op:'signal',pid,signal:9});
  const reply=await call({op:'exchange',pid,eof:true});
  assert.deepEqual(reply.stdout,[42]);
  assert.equal((await call({op:'wait',pid})).returncode,-9);
  await call({op:'spawn',argv:['tool']});
  await new Promise<void>(resolve => setImmediate(resolve));
  await capability.close!();
  assert.equal(cancelled,2);
});

test('owner close during cwd lookup prevents late child admission', async () => {
  const signal = new AbortController().signal;
  let resume!: () => void;
  const fs = createMemoryFuseFileSystem();
  const getattr = fs.getattr.bind(fs);
  const held = new Promise<void>(resolve => {resume=resolve;});
  const context = {signal,cwd:'/',env:{PATH:'/bin'},executionScope:{},
    commandDiscovery:{isExecutable:()=>true},
    fs:{...fs, async getattr(...args:Parameters<typeof getattr>) {await held;return getattr(...args);}},
    invoke:async () => {throw new Error('late launch');},
  } as unknown as CommandContext;
  const capability = createPythonSubprocessCapability(context);
  const launch = capability.call!({op:'spawn',argv:['tool']},{signal});
  await capability.close!();
  resume();
  await assert.rejects(launch,/closed/);
});

test('a cancelled pipe read releases the host call before child retirement', async () => {
  const {capability,call} = setup(async (_name,_args,options) => {
    await new Promise<void>(resolve => options!.signal!.addEventListener('abort',()=>resolve(),{once:true}));
    options!.signal!.throwIfAborted();
    return {exitCode:0};
  });
  const {pid}=await call({op:'spawn',argv:['tool'],stdout:'pipe'});
  const abort=new AbortController();
  const reading=capability.call!({op:'read',pid,stream:'stdout'},{signal:abort.signal});
  const reason=new Error('read cancelled');
  abort.abort(reason);
  await assert.rejects(reading,error=>error===reason);
  await capability.close!();
});
