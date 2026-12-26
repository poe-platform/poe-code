import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

const cases = [
  ['preserves bytes, explicit object mode and split text encoding', `
    const web=new ReadableStream({start(c){c.enqueue(new Uint8Array([0,255]));c.enqueue(new TextEncoder().encode('café'));c.close();}});
    const node=Readable.fromWeb(web,{objectMode:false}),out=[];
    a.equal(node.readableObjectMode,false);
    for await(const chunk of node){a.ok(Buffer.isBuffer(chunk));out.push(chunk);}
    a.equal(Buffer.concat(out).toString('hex'),'00ff636166c3a9');
    a.ok(node.readableEnded);a.ok(node.destroyed);a.ok(web.locked);
    const bytes=Readable.fromWeb(new ReadableStream({type:'bytes',start(c){c.enqueue(Uint8Array.of(99,0,255,99).subarray(1,3));c.close();}}));
    a.equal(Buffer.concat(await bytes.toArray()).toString('hex'),'00ff');
    const first={id:1},second={id:2};
    const objects=Readable.fromWeb(new ReadableStream({start(c){c.enqueue(first);c.enqueue(second);c.close();}}),{objectMode:true});
    const values=await objects.toArray();a.deepEqual(values,[{id:1},{id:2}]);a.equal(values[0],first);a.equal(values[1],second);
    const text=Readable.fromWeb(new ReadableStream({start(c){for(const byte of new TextEncoder().encode('café 😀'))c.enqueue(Uint8Array.of(byte));c.close();}}),{encoding:'utf8'});
    let decoded='';for await(const chunk of text){a.equal(typeof chunk,'string');decoded+=chunk;}a.equal(decoded,'café 😀');
  `],
  ['pulls only on demand and bounds the Node queue', `
    let pulls=0,active=0,maximum=0;
    const web=new ReadableStream({async pull(c){maximum=Math.max(maximum,++active);await tick();c.enqueue(Uint8Array.of(++pulls));active--;if(pulls===5)c.close();}},{highWaterMark:0});
    const node=Readable.fromWeb(web,{highWaterMark:1});a.equal(node.readableHighWaterMark,1);
    await tick();a.equal(pulls,0);a.equal(node.read(),null);await tick();await tick();
    a.equal(pulls,1);a.equal(node.readableLength,1);await tick();a.equal(pulls,1);
    const chunks=[];for await(const chunk of node)chunks.push(chunk);
    a.equal(Buffer.concat(chunks).toString('hex'),'0102030405');a.equal(maximum,1);
    const zero=Readable.fromWeb(new ReadableStream({start(c){c.enqueue(Uint8Array.of(9));c.close();}}),{highWaterMark:0});
    a.equal(Buffer.concat(await zero.toArray()).toString('hex'),'09');
  `],
  ['propagates source failures even before reading', `
    for(const pending of [false,true]){
      let controller;const reason=new Error('source failed');
      const node=Readable.fromWeb(new ReadableStream({start(c){controller=c;}}));
      const closed=new Promise(resolve=>node.once('close',resolve));let received;
      node.on('error',error=>{received=error;});if(pending)node.read();controller.error(reason);
      await closed;a.equal(received,reason);a.ok(node.destroyed);
    }
    const invalid=Readable.fromWeb(new ReadableStream({start(c){c.enqueue({id:1});}}));
    await a.rejects(async()=>{for await(const chunk of invalid){}},{code:'ERR_INVALID_ARG_TYPE'});
  `],
  ['cancels once on destroy and waits for cancellation to settle', `
    for(const failure of [undefined,new Error('stop')]){
      let cancelled=0,reason,finish;const web=new ReadableStream({cancel(error){cancelled++;reason=error;return new Promise(resolve=>{finish=resolve;});}});
      const node=Readable.fromWeb(web);let closed=false,received;
      node.on('error',error=>{received=error;});const done=new Promise(resolve=>node.once('close',()=>{closed=true;resolve();}));
      node.read();node.destroy(failure);node.destroy(failure);await tick();a.equal(cancelled,1);a.equal(reason,failure??null);a.equal(closed,false);
      finish();await done;a.equal(received,failure);
    }
    let cancellations=0;
    const node=Readable.fromWeb(new ReadableStream({start(c){c.close();},cancel(){cancellations++;}}));
    a.deepEqual(await node.toArray(),[]);a.equal(cancellations,0);
  `],
  ['preserves destroy errors when cancellation rejects', `
    for(const reason of [undefined,new Error('destroy failed')]){
      const node=Readable.fromWeb(new ReadableStream({cancel(){throw new Error('cancel failed');}}));
      let received;node.on('error',error=>{received=error;});
      const closed=new Promise(resolve=>node.once('close',resolve));node.destroy(reason);await closed;a.equal(received,reason);
    }
  `],
  ['cancels early iteration and supports abort signals', `
    let cancelled;const node=Readable.fromWeb(new ReadableStream({pull(c){c.enqueue(Uint8Array.of(1));},cancel(reason){cancelled=reason;}}));
    for await(const chunk of node){a.equal(chunk[0],1);break;}await tick();a.equal(cancelled.code,'ABORT_ERR');
    for(const before of [false,true]){
      const controller=new AbortController(),reason=new Error('abort source');let cancelled;
      if(before)controller.abort(reason);
      const node=Readable.fromWeb(new ReadableStream({cancel(error){cancelled=error;}}),{signal:controller.signal});
      const failed=new Promise(resolve=>node.once('error',resolve));if(!before){node.read();controller.abort(reason);}
      const error=await failed;a.equal(error.code,'ABORT_ERR');a.equal(error.cause,reason);a.equal(cancelled,error);
    }
  `],
  ['rejects invalid inputs, locked streams and invalid options', `
    for(const input of [null,undefined,{},new WritableStream()])a.throws(()=>Readable.fromWeb(input),{code:'ERR_INVALID_ARG_TYPE'});
    const locked=new ReadableStream();locked.getReader();a.throws(()=>Readable.fromWeb(locked),TypeError);
    for(const options of [null,1,'bad',[],{objectMode:1},{objectMode:null},{encoding:'unknown'}]){
      const web=new ReadableStream();a.throws(()=>Readable.fromWeb(web,options));a.equal(web.locked,false);
    }
  `],
] as const;

for (const [name, body] of cases) {
  test(`Readable.fromWeb ${name}`, async () => {
    const source = `(async()=>{const {Readable}=require('stream'),a=require('assert/strict');
      const tick=()=>new Promise(resolve=>setImmediate(resolve));
      ${body}
      console.log('ok');
    })().catch(error=>{console.error(error);process.exitCode=1;});`;
    assert.equal(execFileSync(process.execPath, ['-e', source], { encoding: 'utf8', timeout: 5000 }), 'ok\n');
    const fs = createMemoryFuseFileSystem();
    let stdout = '', stderr = '';
    try {
      const result = await createNodeCommand().execute({
        command: 'node', args: ['-e', source], fs, cwd: '/', env: {},
        signal: AbortSignal.timeout(5000), stdin: toByteSource(''),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual([result.exitCode, stdout, stderr], [0, 'ok\n', '']);
    } finally { await fs.destroy(); }
  });
}
