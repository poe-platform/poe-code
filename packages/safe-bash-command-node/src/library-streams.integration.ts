import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readZipArchiveEntries } from '@poe-code/office-package/zip-sync';
import { jszip, reactDom } from '@poe-platform/safe-bash-node-libraries';
import { createNodeCommand, type NodeLibrary } from './index.js';

async function run(source: string, libraries: readonly NodeLibrary[]) {
  const fs=createMemoryFuseFileSystem();const stdout:Uint8Array[]=[];let stderr='';
  try {
    const result=await createNodeCommand({libraries}).execute({
      command:'node',args:['--input-type=module','-e',source],fs,cwd:'/',env:{},signal:new AbortController().signal,
      stdin:toByteSource(''),stdout:{async write(bytes){stdout.push(bytes.slice());}},
      stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    return {...result,stdout:Buffer.concat(stdout),stderr};
  } finally {await fs.destroy();}
}

test('ReactDOM Node streams render Unicode and escaped content through standard output', async () => {
  const result=await run(`
    import React from 'react';import {renderToPipeableStream} from 'react-dom/server';
    const stream=renderToPipeableStream(React.createElement('h1',null,'café & <tag> 😀'),{
      onShellReady(){stream.pipe(process.stdout);},
      onError(error){throw error;},
    });
  `,[reactDom]);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stderr,'');
  assert.equal(result.stdout.toString(),'<h1>café &amp; &lt;tag&gt; 😀</h1>');
});

test('ReactDOM Web Streams render Unicode and escaped content through standard output', async () => {
  const result=await run(`
    import React from 'react';import {renderToReadableStream} from 'react-dom/server';
    const stream=await renderToReadableStream(React.createElement('h1',null,'café & <tag> 😀'));
    await stream.allReady;
    for await(const bytes of stream)process.stdout.write(bytes);
  `,[reactDom]);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout.toString(),'<h1>café &amp; &lt;tag&gt; 😀</h1>');
});

test('React Suspense streams its fallback before an asynchronous component resolves', async () => {
  const result=await run(`
    import React from 'react';import {renderToReadableStream} from 'react-dom/server';
    let resolve;const deferred=new Promise(done=>{resolve=done;});
    function Content(){return React.createElement('strong',null,React.use(deferred));}
    const stream=await renderToReadableStream(React.createElement('div',null,'shell',React.createElement(React.Suspense,
      {fallback:React.createElement('i',null,'loading')},React.createElement(Content))));
    const reader=stream.getReader();
    const first=await reader.read();
    const fallback=new TextDecoder().decode(first.value);
    if(first.done || !fallback.includes('<i>loading</i>') || fallback.includes('resolved'))throw new Error('fallback not streamed');
    process.stdout.write(first.value);
    resolve('resolved café 😀');
    while(true){const {done,value}=await reader.read();if(done)break;process.stdout.write(value);}
    await stream.allReady;
  `,[reactDom]);
  assert.equal(result.exitCode,0,result.stderr);
  const html=result.stdout.toString();
  assert.match(html,/<i>loading<\/i>/);
  assert.match(html,/<strong>resolved café 😀<\/strong>/);
  assert.ok(html.indexOf('loading')<html.indexOf('resolved'));
});

test('ReactDOM rendering errors reject with their original reason and a later render succeeds', async () => {
  const result=await run(`
    import React from 'react';import {renderToReadableStream} from 'react-dom/server';
    const reason=new Error('component failed');let observed;
    function Broken(){throw reason;}
    try {
      await renderToReadableStream(React.createElement(Broken),{onError(error){observed=error;}});
      throw new Error('render succeeded');
    } catch(error){if(error!==reason || observed!==reason)throw error;}
    const stream=await renderToReadableStream(React.createElement('p',null,'recovered'));
    for await(const bytes of stream)process.stdout.write(bytes);
  `,[reactDom]);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout.toString(),'<p>recovered</p>');
});

test('aborting a suspended React stream finishes its fallback and reports the supplied reason', async () => {
  const result=await run(`
    import React from 'react';import {renderToReadableStream} from 'react-dom/server';
    const controller=new AbortController(),reason=new Error('stop suspended render');let observed;
    const pending=new Promise(()=>{});
    function Pending(){return React.use(pending);}
    const stream=await renderToReadableStream(React.createElement(React.Suspense,
      {fallback:React.createElement('i',null,'fallback')},React.createElement(Pending)),
      {signal:controller.signal,onError(error){observed=error;return 'cancelled-render';}});
    controller.abort(reason);
    await stream.allReady;
    if(observed!==reason)throw new Error('lost cancellation reason');
    for await(const bytes of stream)process.stdout.write(bytes);
  `,[reactDom]);
  assert.equal(result.exitCode,0,result.stderr);
  assert.match(result.stdout.toString(),/<i>fallback<\/i>/);
  assert.match(result.stdout.toString(),/cancelled-render/);
});

test('JSZip streams compressed binary members to stdout with valid sizes and checksums', async () => {
  const result=await run(`
    import JSZip from 'jszip';import {Readable} from 'node:stream';import {pipeline} from 'node:stream/promises';
    const zip=new JSZip();
    zip.file('input.bin',Readable.from((async function*(){
      for(let offset=0;offset<150000;offset+=1024){
        const chunk=Buffer.alloc(Math.min(1024,150000-offset));
        for(let i=0;i<chunk.length;i++)chunk[i]=(offset+i)%251;
        yield chunk;
      }
    })()));
    zip.file('日本語.txt','café 😀');zip.file('empty.bin',Buffer.alloc(0));
    await pipeline(zip.generateNodeStream({streamFiles:true,compression:'DEFLATE'}),process.stdout);
  `,[jszip]);
  assert.equal(result.exitCode,0,result.stderr);
  const entries=readZipArchiveEntries(result.stdout);
  assert.deepEqual(entries.get('input.bin'),Uint8Array.from({length:150000},(_,i)=>i%251));
  assert.equal(new TextDecoder().decode(entries.get('日本語.txt')),'café 😀');
  assert.equal(entries.get('empty.bin')?.length,0);
});

test('JSZip propagates a streamed member failure to its output pipeline', async () => {
  const result=await run(`
    import JSZip from 'jszip';import {Readable} from 'node:stream';import {pipeline} from 'node:stream/promises';
    const zip=new JSZip();zip.file('broken.bin',Readable.from((async function*(){
      yield Buffer.from([0,255]);throw new Error('member source failed');
    })()));
    await pipeline(zip.generateNodeStream({streamFiles:true}),process.stdout);
  `,[jszip]);
  assert.equal(result.exitCode,1);
  assert.match(result.stderr,/member source failed/);
});

test('React Node streaming respects a slow writable and sends Suspense fallback first', async () => {
  const result=await run(`
    import React from 'react';import {renderToPipeableStream} from 'react-dom/server';
    import {Writable} from 'node:stream';import {finished} from 'node:stream/promises';
    let resolve;const deferred=new Promise(done=>{resolve=done;});let first=true,allReady=false;
    function Content(){return React.createElement('strong',null,React.use(deferred));}
    const destination=new Writable({highWaterMark:1,write(chunk,encoding,callback){
      if(first){
        first=false;
        if(!chunk.toString().includes('<i>loading</i>')||allReady)throw new Error('fallback not streamed first');
        resolve('resolved café 😀');
      }
      process.stdout.write(chunk);setImmediate(callback);
    }});
    const rendering=renderToPipeableStream(React.createElement('div',null,React.createElement(React.Suspense,
      {fallback:React.createElement('i',null,'loading')},React.createElement(Content))),{
      onAllReady(){allReady=true;},onError(error){throw error;},
    });
    if(rendering.pipe(destination)!==destination)throw new Error('pipe return value');
    await finished(destination);
    if(!allReady)throw new Error('completion callback missing');
    try{rendering.pipe(destination);throw new Error('second pipe accepted');}
    catch(error){if(!error.message.includes('one writable stream'))throw error;}
  `,[reactDom]);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stderr,'');
  const html=result.stdout.toString();
  assert.match(html,/<i>loading<\/i>/);
  assert.match(html,/<strong>resolved café 😀<\/strong>/);
  assert.ok(html.indexOf('loading')<html.indexOf('resolved'));
});

test('React Node shell failures preserve the reason and destroy an early pipe destination', async () => {
  const result=await run(`
    import React from 'react';import {renderToPipeableStream} from 'react-dom/server';
    import {PassThrough} from 'node:stream';import {finished} from 'node:stream/promises';
    const reason=new Error('component failed'),events=[];
    function Broken(){throw reason;}
    const destination=new PassThrough();
    const rendering=renderToPipeableStream(React.createElement(Broken),{
      onError(error){if(error!==reason)throw error;events.push('error');},
      onShellError(error){if(error!==reason)throw error;events.push('shell-error');},
      onShellReady(){throw new Error('shell unexpectedly ready');},
    });
    rendering.pipe(destination);
    try{await finished(destination);throw new Error('render succeeded');}
    catch(error){if(error!==reason)throw error;}
    if(!destination.destroyed)throw new Error('destination still open');
    console.log(events.join(','));
  `,[reactDom]);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stderr,'');
  assert.equal(result.stdout.toString(),'error,shell-error\n');
});

test('React Node abort finishes the Suspense fallback with the original reason', async () => {
  const result=await run(`
    import React from 'react';import {renderToPipeableStream} from 'react-dom/server';
    import {PassThrough} from 'node:stream';
    const pending=new Promise(()=>{}),reason=new Error('stop suspended render');let observed,allReady=false;
    function Pending(){return React.use(pending);}
    const destination=new PassThrough();
    const rendering=renderToPipeableStream(React.createElement('div',null,React.createElement(React.Suspense,
      {fallback:React.createElement('i',null,'fallback')},React.createElement(Pending))),{
      onShellReady(){rendering.pipe(destination);rendering.abort(reason);},
      onAllReady(){allReady=true;},onError(error){observed=error;return 'cancelled-render';},
    });
    for await(const bytes of destination)process.stdout.write(bytes);
    if(observed!==reason||!allReady)throw new Error('lost abort reason or completion');
  `,[reactDom]);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stderr,'');
  assert.match(result.stdout.toString(),/<i>fallback<\/i>/);
  assert.match(result.stdout.toString(),/cancelled-render/);
});
