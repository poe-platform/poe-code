import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, statFusePath } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source: string, options: NodeCommandsOptions = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem(); let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand(options).execute({
      command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {}, signal,
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test('process emits exit after queued work and preserves EventEmitter listener semantics', async () => {
  const source = `
    import importedProcess from 'node:process'; import events from 'node:events';
    console.log(process instanceof events.EventEmitter,importedProcess===process);
    console.log(Object.prototype.toString.call(process),JSON.stringify(Object.getOwnPropertyDescriptor(process,Symbol.toStringTag)));
    const removed=()=>console.log('removed');
    process.on('exit',removed);process.removeListener('exit',removed);
    process.prependOnceListener('exit',function(code){console.log('first',code,this===process);});
    process.addListener('exit',code=>console.log('last',code));
    process.on('custom',(a,b)=>console.log('custom',a,b));process.emit('custom',1,2);
    process.exitCode=7;
    process.nextTick(()=>console.log('tick'));Promise.resolve().then(()=>console.log('promise'));
    setImmediate(()=>console.log('immediate'));console.log('entry');
  `;
  const result=await run(source);
  assert.equal(result.exitCode,7,result.stderr);
  // Recorded from Node 22.22.0 and 26.15.0 with the ESM entry above.
  assert.equal(result.stdout,'true true\n[object process] {"value":"process","writable":true,"enumerable":false,"configurable":false}\ncustom 1 2\nentry\npromise\ntick\nimmediate\nfirst 7 true\nlast 7\n');
});

test('exit listeners can synchronously write virtual files and change exitCode but scheduled work is abandoned', async () => {
  const fs=createMemoryFuseFileSystem();let stderr='';
  try {
    const result=await createNodeCommand().execute({
      command:'node',args:['-e',`
        process.on('exit',code=>{
          require('fs').writeFileSync('/exit',String(code));process.exitCode=3;
          setImmediate(()=>require('fs').writeFileSync('/timer','bad'));
          process.nextTick(()=>require('fs').writeFileSync('/tick','bad'));
          Promise.resolve().then(()=>require('fs').writeFileSync('/promise','bad'));
        });
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(){}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,3,stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs,'/exit')),'0');
    for(const path of ['/timer','/tick','/promise'])await assert.rejects(statFusePath(fs,path),{code:'ENOENT'});
  } finally {await fs.destroy();}
});

for(const source of [
  `throw new Error('entry failed')`,
  `setImmediate(()=>{throw new Error('callback failed')})`,
  `Promise.reject(new Error('promise failed'))`,
]) {
  test('uncaught guest failure emits exit with code one: '+source,async()=>{
    const result=await run(`process.on('exit',code=>console.log('exit',code));${source}`);
    assert.equal(result.exitCode,1);
    assert.match(result.stderr,/failed/);
    assert.equal(result.stdout,'exit 1\n');
  });
}

test('a throwing exit listener fails once and skips later listeners',async()=>{
  const result=await run(`process.on('exit',()=>{console.log('once');throw new Error('exit failed')});process.on('exit',()=>console.log('later'));`);
  assert.equal(result.exitCode,1);
  assert.equal(result.stdout,'once\n');
  assert.match(result.stderr,/exit failed/);
});

for(const [source,options] of [
  [`try{console.log('x'.repeat(101))}catch{}`,{limits:{outputBytes:100}}],
  [`while(true){}`,{limits:{timeoutMs:100}}],
] as const) {
  test('fatal resource limits do not run guest exit listeners: '+source,async()=>{
    const result=await run(`process.on('exit',()=>console.log('cleanup'));${source}`,options);
    assert.equal(result.exitCode,1);
    assert.doesNotMatch(result.stdout,/cleanup/);
    assert.match(result.stderr,/limit exceeded|interrupted|deadline/);
  });
}

test('exit listeners remain bounded by the invocation deadline',async()=>{
  const result=await run(`process.on('exit',()=>{while(true){}})`,{limits:{timeoutMs:100}});
  assert.equal(result.exitCode,1);
  assert.match(result.stderr,/interrupted|deadline/);
});

test('external cancellation skips guest exit cleanup and retires queued callbacks',async()=>{
  const fs=createMemoryFuseFileSystem(),controller=new AbortController(),reason=new Error('cancel command');let stdout='';
  try {
    await assert.rejects(async()=>createNodeCommand().execute({
      command:'node',args:['-e',`
        process.on('exit',()=>require('fs').writeFileSync('/exit','bad'));
        setImmediate(()=>console.log('late'));console.log('cancel');
      `],fs,cwd:'/',env:{},signal:controller.signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);controller.abort(reason);}},stderr:{async write(){}},
    }),error=>error===reason);
    assert.equal(stdout,'cancel\n');
    await assert.rejects(statFusePath(fs,'/exit'),{code:'ENOENT'});
  } finally {await fs.destroy();}
});
