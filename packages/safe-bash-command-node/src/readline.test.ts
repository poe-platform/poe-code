import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

async function run(source: string) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {},
      signal: AbortSignal.timeout(5000), stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    return stdout;
  } finally { await fs.destroy(); }
}

test('readline iterates split CRLF, Unicode and a final unterminated line', async () => {
  assert.equal(await run(String.raw`
    const {Readable}=require('stream');
    const rl=require('node:readline').createInterface({input:Readable.from(['a\r','\ncafé\n','last']),crlfDelay:Infinity,terminal:false});
    const lines=[];for await(const line of rl)lines.push(line);
    console.log(JSON.stringify(lines));
  `), '["a","café","last"]\n');
});

test('readline shares CommonJS and ESM exports and emits lines before closing once', async () => {
  assert.equal(await run(String.raw`
    import readline,{createInterface,Interface} from 'node:readline';
    const {Readable}=require('stream'),input=Readable.from(['a\n','b\n']);
    const rl=require('readline').createInterface({input,terminal:false}),out=[];
    console.log(readline===require('readline'),createInterface===readline.createInterface,rl instanceof Interface,rl instanceof require('events'));
    let closed=0;rl.on('line',x=>out.push(x));rl.on('close',()=>closed++);
    await new Promise(r=>rl.once('close',r));rl.close();
    console.log(JSON.stringify(out),closed,input.listenerCount('data'),input.listenerCount('end'),input.listenerCount('error'));
  `), 'true true true true\n["a","b"] 1 0 0 0\n');
});

test('readline decodes split UTF-8 bytes, preserves empty lines and drops incomplete trailing bytes', async () => {
  assert.equal(await run(String.raw`
    const {Readable}=require('stream'),{createInterface}=require('readline');
    for(const bytes of [Buffer.from('café 😀\r\n\nlast\rfin'),Buffer.from('\n\r\n\r'),Buffer.from([0x61,0xe2,0x82]),Buffer.alloc(0)]){
      const input=Readable.from(Array.from(bytes,byte=>Buffer.from([byte]))),lines=[];
      for await(const line of createInterface({input,terminal:false,crlfDelay:Infinity}))lines.push(line);
      console.log(JSON.stringify(lines));
    }
  `), '["café 😀","","last","fin"]\n["","",""]\n["a"]\n[]\n');
});

test('readline handles virtual file streams and early iterator return without destroying input', async () => {
  assert.equal(await run(String.raw`
    const fs=require('fs'),{Readable}=require('stream'),{createInterface}=require('readline');
    fs.writeFileSync('/lines','café\r\nlast');const lines=[];
    for await(const line of createInterface({input:fs.createReadStream('/lines',{highWaterMark:1}),terminal:false,crlfDelay:Infinity}))lines.push(line);
    console.log(JSON.stringify(lines));
    const input=new Readable({read(){}}),rl=createInterface({input,terminal:false});let closed=0;
    rl.on('close',()=>closed++);const iterator=rl[Symbol.asyncIterator]();
    input.push('first\n');console.log((await iterator.next()).value);await iterator.return();rl.close();
    console.log(closed,rl.closed,input.destroyed,input.isPaused(),input.listenerCount('data'),input.listenerCount('error'));
  `), '["café","last"]\nfirst\n1 true false true 0 0\n');
});

test('readline forwards input errors and explicit close discards an unfinished line', async () => {
  assert.equal(await run(String.raw`
    const {Readable}=require('stream'),{createInterface}=require('readline');
    const input=new Readable({read(){}}),rl=createInterface({input,terminal:false}),out=[];
    rl.on('line',line=>out.push(line));rl.on('error',error=>console.log(error.message));
    input.emit('data',Buffer.from('unfinished'));input.emit('error',new Error('read failed'));
    rl.close();input.emit('data',Buffer.from('\n'));console.log(JSON.stringify(out),rl.closed);
  `), 'read failed\n[] true\n');
});

test('readline pauses a slow iterator and resumes input without dropping lines', async () => {
  assert.equal(await run(String.raw`
    const {Readable}=require('stream'),{createInterface}=require('readline');let produced=0;
    const input=new Readable({objectMode:true,highWaterMark:1,read(){this.push(produced<2200?String(produced++)+'\n':null);}});
    const rl=createInterface({input,terminal:false}),iterator=rl[Symbol.asyncIterator]();
    await new Promise(resolve=>setImmediate(resolve));console.log(produced<2200,input.isPaused());
    let count=0;for await(const line of iterator){if(line!==String(count++))throw new Error('lost line');}
    console.log(count,rl.closed);
  `), 'true true\n2200 true\n');
});

test('readline honors crlfDelay across delayed chunks and empty chunks', async () => {
  assert.equal(await run(String.raw`
    const {Readable}=require('stream'),{createInterface}=require('readline');
    const inputs=Array.from({length:3},()=>new Readable({read(){}})),lines=[[],[],[]];
    const interfaces=inputs.map((input,index)=>createInterface({input,terminal:false,crlfDelay:index?Infinity:100}));
    interfaces.forEach((rl,index)=>rl.on('line',line=>lines[index].push(line)));
    inputs.forEach((input,index)=>{input.emit('data','a\r');if(index===2)input.emit('data','');});
    console.log(JSON.stringify(lines));
    await new Promise(resolve=>setTimeout(resolve,150));
    inputs.forEach(input=>{input.emit('data','\nb\n');input.emit('end');});
    console.log(JSON.stringify(lines));
  `), '[["a"],["a"],["a"]]\n[["a","","b"],["a","b"],["a","","b"]]\n');
});

test('readline explicit close settles a waiting iterator', async () => {
  assert.equal(await run(String.raw`
    const {Readable}=require('stream'),{createInterface}=require('readline');
    const input=new Readable({read(){}}),rl=createInterface({input,terminal:false}),iterator=rl[Symbol.asyncIterator]();
    const pending=iterator.next();rl.close();console.log((await pending).done,(await iterator.next()).done);
  `), 'true true\n');
});
