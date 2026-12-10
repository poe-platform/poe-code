import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source: string, mode: 'commonjs' | 'module' = 'commonjs', options: NodeCommandsOptions = {}) {
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try {
    const result=await createNodeCommand(options).execute({
      command:'node',args:['--input-type='+mode,'-e',source],fs,cwd:'/',env:{},signal:new AbortController().signal,
      stdin:toByteSource(''),stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},
      stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    return {...result,stdout,stderr};
  } finally {await fs.destroy();}
}

for(const [mode,expected] of [
  ['commonjs',['entry','tick1','tick2','nested','promise','microtask','promise from tick','tick from promise']],
  ['module',['entry','promise','microtask','tick1','tick2','tick from promise','nested','promise from tick']],
] as const) {
  test(`nextTick preserves Node's ${mode} ordering relative to Promise jobs`,async()=>{
    const result=await run(`
      const events=[];
      process.nextTick(()=>{events.push('tick1');process.nextTick(()=>events.push('nested'));Promise.resolve().then(()=>events.push('promise from tick'));});
      process.nextTick(()=>events.push('tick2'));
      Promise.resolve().then(()=>{events.push('promise');process.nextTick(()=>events.push('tick from promise'));});
      queueMicrotask(()=>events.push('microtask'));
      events.push('entry');setImmediate(()=>console.log(JSON.stringify(events)));
    `,mode);
    assert.equal(result.exitCode,0,result.stderr);
    assert.deepEqual(JSON.parse(result.stdout),expected);
  });
}

test('nextTick callbacks run before Promise jobs scheduled by a timer',async()=>{
  const result=await run(`
    setImmediate(()=>{
      console.log('timer');
      Promise.resolve().then(()=>console.log('promise'));
      process.nextTick(()=>console.log('tick'));
      queueMicrotask(()=>console.log('microtask'));
      setImmediate(()=>console.log('later timer'));
    });
  `,'module');
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'timer\ntick\npromise\nmicrotask\nlater timer\n');
});

test('nextTick preserves arguments, module identity and asynchronous callback delivery',async()=>{
  const result=await run(`
    import {nextTick} from 'node:process';
    if(nextTick!==process.nextTick || nextTick!==require('process').nextTick)throw new Error('identity');
    const value={number:42};let called=false;
    const result=nextTick((argument,text)=>{called=true;if(argument!==value)throw new Error('identity');console.log(argument.number,text);},value,'café 😀');
    if(called || result!==undefined)throw new Error('synchronous delivery');
    for(const invalid of [null,undefined,42,'callback',{}]) {
      try{nextTick(invalid);throw new Error('accepted invalid callback');}
      catch(error){if(!(error instanceof TypeError))throw error;}
    }
  `,'module');
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'42 café 😀\n');
});

test('nextTick can resolve top-level await and complete asynchronous filesystem operations',async()=>{
  const result=await run(`
    import fs from 'node:fs';
    const value=await new Promise(resolve=>process.nextTick(resolve,'saved'));
    process.nextTick(async()=>{
      await fs.promises.writeFile('/tick',value);
      console.log(await fs.promises.readFile('/tick','utf8'));
    });
  `,'module');
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'saved\n');
});

test('a rejection handler added by nextTick runs before unhandled rejection reporting',async()=>{
  const result=await run(`
    Promise.resolve().then(()=>{
      const rejected=Promise.reject(new Error('handled rejection'));
      process.nextTick(()=>rejected.catch(error=>console.log(error.message)));
    });
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'handled rejection\n');
});

for(const callback of [
  `()=>{throw new Error('tick failed');}`,
  `async()=>{await Promise.resolve();throw new Error('tick failed');}`,
])test(`nextTick failures retire pending output: ${callback}`,async()=>{
  const result=await run(`
    process.nextTick(${callback});
    setImmediate(()=>console.log('unexpected timer'));
  `);
  assert.equal(result.exitCode,1);
  assert.match(result.stderr,/tick failed/);
  assert.equal(result.stdout,'');
});

test('nextTick scheduling obeys fatal operation limits even when caught',async()=>{
  const result=await run(`try{for(let i=0;i<100;i++)process.nextTick(()=>{});}catch{}`, 'commonjs', {limits:{operations:40}});
  assert.equal(result.exitCode,1);
  assert.match(result.stderr,/operations limit exceeded|interrupted/);
});

test('nextTick retained arguments remain charged to the guest heap',async()=>{
  const result=await run(`
    try{for(let i=0;i<20;i++)process.nextTick(()=>{},new Uint8Array(2*1024*1024));}catch{}
  `,'commonjs',{limits:{memoryBytes:16*1024*1024}});
  assert.equal(result.exitCode,1);
  assert.match(result.stderr,/out of memory/i);
});

test('a thrown nextTick error retires later ticks before they can write',async()=>{
  const result=await run(`
    process.nextTick(()=>{throw new Error('first failure');});
    process.nextTick(()=>console.log('unexpected tick'));
  `);
  assert.equal(result.exitCode,1);
  assert.match(result.stderr,/first failure/);
  assert.equal(result.stdout,'');
});

test('parent cancellation interrupts recursive nextTick scheduling',async()=>{
  const fs=createMemoryFuseFileSystem();const controller=new AbortController(),reason=new Error('cancel ticks');
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    await assert.rejects(async()=>createNodeCommand({limits:{operations:100000}}).execute({
      command:'node',args:['-e',`
        process.nextTick(()=>{console.log('ready');const loop=()=>process.nextTick(loop);loop();});
      `],fs,cwd:'/',env:{},signal:controller.signal,stdin:toByteSource(''),
      stdout:{async write(){timer=setTimeout(()=>controller.abort(reason),0);}},stderr:{async write(){}},
    }),error=>error===reason);
  } finally {clearTimeout(timer);await fs.destroy();}
});

test('Node stream nextTick callbacks run before timers and preserve CJS Promise ordering',async()=>{
  const result=await run(`
    process.stdout.write('written',()=>console.log('callback'));
    Promise.resolve().then(()=>console.log('promise'));
    setImmediate(()=>console.log('timer'));
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'writtencallback\npromise\ntimer\n');
});

for(const [mode,expected]of [
  ['commonjs','preload\nentry\npreload tick\nentry tick\npreload promise\nentry promise\n'],
  ['module','preload\npreload tick\npreload promise\nentry\nentry promise\nentry tick\n'],
]as const)test(`preloads preserve ${mode} startup ordering`,async()=>{
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try{
    await writeFuseFile(fs,'/preload.cjs',new TextEncoder().encode(`
      console.log('preload');process.nextTick(()=>console.log('preload tick'));
      Promise.resolve().then(()=>console.log('preload promise'));
    `));
    const result=await createNodeCommand().execute({
      command:'node',args:['--input-type='+mode,'-r','/preload.cjs','-e',`
        console.log('entry');process.nextTick(()=>console.log('entry tick'));
        Promise.resolve().then(()=>console.log('entry promise'));
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},
      stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);
    assert.equal(stdout,expected);
  }finally{await fs.destroy();}
});

test('ESM entry runs before ticks queued by preload promises and can handle their rejections',async()=>{
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try{
    await writeFuseFile(fs,'/preload.cjs',new TextEncoder().encode(`
      process.nextTick(()=>console.log('preload tick'));
      Promise.resolve().then(()=>{console.log('preload promise');process.nextTick(()=>console.log('late preload tick'));});
      globalThis.preloadRejection=Promise.reject(new Error('handled'));
    `));
    const result=await createNodeCommand().execute({
      command:'node',args:['--input-type=module','-r','/preload.cjs','-e',`
        console.log('entry');preloadRejection.catch(error=>console.log(error.message));
        process.nextTick(()=>console.log('entry tick'));
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},
      stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);
    assert.equal(stdout,'preload tick\npreload promise\nentry\nhandled\nlate preload tick\nentry tick\n');
  }finally{await fs.destroy();}
});
