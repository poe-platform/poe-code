import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource, type ByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source: string, input: ByteSource = toByteSource(''), options: NodeCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await createNodeCommand(options).execute({
      command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: input,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
  } finally { await fs.destroy(); }
}

test('standard input and output are Node streams preserving piped binary data', async () => {
  const bytes = Uint8Array.from({length: 150_000}, (_, i) => i % 256);
  const result = await run(`
    import {Readable,Writable,Transform} from 'node:stream';
    import {pipeline} from 'node:stream/promises';
    import processModule, {stdin,stdout,stderr} from 'node:process';
    if (processModule !== process || stdin !== process.stdin || stdout !== process.stdout || stderr !== process.stderr) throw new Error('process identity');
    if (!(stdin instanceof Readable) || !(stdout instanceof Writable) || !(stderr instanceof Writable)) throw new Error('stream identity');
    if (stdin.fd !== 0 || stdout.fd !== 1 || stderr.fd !== 2) throw new Error('descriptor identity');
    await pipeline(stdin,new Transform({transform(chunk,encoding,callback){
      if (!Buffer.isBuffer(chunk) || chunk.length > 65536) throw new Error('unbounded chunk');
      callback(null,chunk);
    }}),stdout);
  `, toByteSource(bytes));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.stdout, Buffer.from(bytes));
});

test('standard input decodes split Unicode, skips empty chunks and is consumed once', async () => {
  const result = await run(`
    process.stdin.setEncoding('utf8');
    let value=''; for await (const chunk of process.stdin) value+=chunk;
    console.log(value,require('fs').readFileSync(0).length);
  `, {async *[Symbol.asyncIterator]() {
    for (const byte of new TextEncoder().encode('café 😀')) { yield new Uint8Array(); yield Uint8Array.of(byte); }
  }});
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), 'café 😀 0\n');
});

test('synchronous reads consume the same input as process.stdin', async () => {
  const result = await run(`
    console.log(require('fs').readFileSync(0,'utf8'));
    let count=0; for await (const chunk of process.stdin) count+=chunk.length;
    console.log(count);
  `, toByteSource('shared input'));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), 'shared input\n0\n');
});

test('standard output callbacks, drain and console preserve write ordering', async () => {
  const result = await run(`
    const {once}=require('events');
    const order=[];
    const returned=process.stdout.write(Buffer.alloc(65537,65),()=>order.push('callback'));
    if (returned) throw new Error('missing backpressure');
    const drained=once(process.stdout,'drain');
    order.push('entry');
    console.log('tail');
    await drained;
    process.stderr.write(order.join(','),'utf8',()=>console.error('done'));
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), 'A'.repeat(65537)+'tail\n');
  assert.equal(result.stderr, 'entry,callbackdone\n');
});

test('ordinary pipe leaves stdout open for later output', async () => {
  const result = await run(`
    const {Readable}=require('stream');
    const {once}=require('events');
    const input=Readable.from(['first']);
    input.pipe(process.stdout);
    await once(input,'end');
    await new Promise(resolve=>setImmediate(resolve));
    process.stdout.write('second');
    if(process.stdout.writableEnded) throw new Error('stdout ended');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), 'firstsecond');
});

test('console writes use the same corked standard output queue', async () => {
  const result=await run(`
    process.stdout.cork();
    process.stdout.write('first');
    console.log('second');
    process.stdout.uncork();
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout.toString(),'firstsecond\n');
});

test('paused input is released when its invocation finishes', async () => {
  let closed=0;
  const result=await run(`
    process.stdin.once('data',chunk=>{process.stdin.pause();process.stdout.write(chunk);});
  `,{async *[Symbol.asyncIterator](){
    try {yield Uint8Array.of(42);yield new Uint8Array(65536);yield Uint8Array.of(43);}
    finally {closed++;}
  }});
  assert.equal(result.exitCode,0,result.stderr);
  assert.deepEqual(result.stdout,Buffer.from([42]));
  assert.equal(closed,1);
});

test('input cleanup failures do not replace the primary guest error', async () => {
  let closed=0;
  const result=await run(`
    process.stdin.once('data',()=>{throw new Error('primary guest failure');});
  `,{[Symbol.asyncIterator](){return {
    async next(){return {done:false,value:Uint8Array.of(42)};},
    async return(){closed++;throw new Error('secondary cleanup failure');},
  };}});
  assert.equal(result.exitCode,1);
  assert.match(result.stderr,/primary guest failure/);
  assert.doesNotMatch(result.stderr,/secondary cleanup failure/);
  assert.equal(closed,1);
});

test('stdin source is exhausted before the script reads its standard input stream', async () => {
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try {
    const result=await createNodeCommand({limits:{fileBytes:64}}).execute({
      command:'node',args:[],fs,cwd:'/',env:{},signal:new AbortController().signal,
      stdin:toByteSource(`(async()=>{let size=0;for await(const chunk of process.stdin)size+=chunk.length;console.log(size);})()`),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},
      stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);
    assert.equal(stdout,'0\n');
  } finally {await fs.destroy();}
});

test('output sink errors reach stream callbacks with their error codes', async () => {
  const fs=createMemoryFuseFileSystem();let stderr='';
  try {
    const result=await createNodeCommand().execute({
      command:'node',args:['-e',`
        process.stdout.on('error',error=>console.error('event',error.code));
        process.stdout.write('bytes',error=>console.error('callback',error.code));
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(){throw Object.assign(new Error('sink closed'),{code:'EPIPE'});}},
      stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);
    assert.equal(stderr,'callback EPIPE\nevent EPIPE\n');
  } finally {await fs.destroy();}
});

test('early input destruction returns the producer without draining it', async () => {
  let pulled=0, closed=0;
  const result = await run(`
    process.stdin.once('data',chunk=>{process.stdout.write(chunk);process.stdin.destroy();});
  `, {async *[Symbol.asyncIterator]() {
    try { for(let i=0;i<100;i++){pulled++;yield Uint8Array.of(i);} }
    finally { closed++; }
  }});
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.stdout, Buffer.from([0]));
  assert.equal(pulled, 1);
  assert.equal(closed, 1);
});

test('unused standard input does not acquire its producer', async () => {
  const result = await run(`console.log('no input');`, {
    [Symbol.asyncIterator]() { throw new Error('unexpected acquisition'); },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), 'no input\n');
});

test('input and output limits remain fatal when stream errors are handled', async () => {
  const input=await run(`
    try { for await(const chunk of process.stdin) {} } catch {}
  `, toByteSource('x'.repeat(65)), {limits:{fileBytes:64}});
  assert.equal(input.exitCode,1);
  assert.match(input.stderr,/input limit exceeded/);
  const output=await run(`
    process.stdout.on('error',()=>{});process.stdout.end('x'.repeat(65));
  `, toByteSource(''), {limits:{outputBytes:64}});
  assert.equal(output.exitCode,1);
  assert.match(output.stderr,/output limit exceeded/);
});

test('input producer errors retain their message and close the iterator', async () => {
  let closed=0;
  const result=await run(`await require('stream/promises').pipeline(process.stdin,process.stdout);`, {
    [Symbol.asyncIterator]() { return {
      async next() { throw new Error('upstream broke'); },
      async return() { closed++; return {done:true,value:undefined}; },
    }; },
  });
  assert.equal(result.exitCode,1);
  assert.match(result.stderr,/upstream broke/);
  assert.equal(closed,1);
});

test('caller cancellation interrupts a blocked input read and returns its iterator', async () => {
  const fs=createMemoryFuseFileSystem();
  const controller=new AbortController(), reason=new Error('cancel input');
  let closed=0;
  try {
    await assert.rejects(async () => createNodeCommand().execute({
      command:'node',args:['-e',`process.stdin.resume();`],fs,cwd:'/',env:{},signal:controller.signal,
      stdin:{[Symbol.asyncIterator](){return {
        next(){queueMicrotask(()=>controller.abort(reason));return new Promise<IteratorResult<Uint8Array>>(()=>{});},
        async return(){closed++;return {done:true,value:undefined};},
      };}},stdout:{async write(){}},stderr:{async write(){}},
    }), error=>error===reason);
    assert.equal(closed,1);
  } finally {await fs.destroy();}
});
