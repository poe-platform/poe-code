import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource, type FuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

async function run(fs: FuseFileSystem, source: string) {
  let stdout = '', stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {},
    signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  return stdout;
}

test('FileHandle.readv preserves buffers, explicit positions, the shared cursor and EOF', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input', Buffer.from('abcdef\n'));
    const stdout = await run(fs, `
      const fs=require('node:fs'),handle=await fs.promises.open('/input','r');
      const first=Buffer.alloc(2),second=Buffer.alloc(3),buffers=[first,second];
      const result=await handle.readv(buffers,1);
      console.log(result.bytesRead,result.buffers===buffers,result.buffers[0]===first,result.buffers[1]===second,buffers.join('|'));
      console.log((await handle.readv(buffers)).bytesRead,buffers.join('|'));
      const byte=Buffer.alloc(1);fs.readSync(handle.fd,byte);console.log(byte.toString());
      buffers.forEach(buffer=>buffer.fill('.'));
      console.log((await handle.readv(buffers,null)).bytesRead,JSON.stringify(buffers.join('|')));
      console.log((await handle.readv(buffers)).bytesRead,JSON.stringify(buffers.join('|')));
      await handle.close();
      try{await handle.readv(buffers);}catch(error){console.log(error.code);}
    `);
    assert.equal(stdout, '5 true true true bc|def\n5 ab|cde\nf\n1 "\\n.|..."\n0 "\\n.|..."\nEBADF\n');
  } finally { await fs.destroy(); }
});

test('readvSync scatters into byte views without changing bytes outside their bounds', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input', Buffer.from('abcdef\n'));
    const stdout = await run(fs, `
      import {openSync,readvSync,readSync,closeSync} from 'node:fs';
      const fd=openSync('/input','r'),storage=new Uint8Array(8).fill(45);
      const buffers=[new DataView(storage.buffer,1,2),Buffer.alloc(0),new Uint16Array(storage.buffer,4,1)];
      console.log(readvSync(fd,buffers,1),Buffer.from(storage).toString());
      console.log(readvSync(fd,buffers),Buffer.from(storage).toString());
      const byte=Buffer.alloc(1);readSync(fd,byte);console.log(byte.toString());closeSync(fd);
    `);
    assert.equal(stdout, '4 -bc-de--\n4 -ab-cd--\ne\n');
  } finally { await fs.destroy(); }
});

test('callback readv is deferred and returns the original buffers with either position overload', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input', Buffer.from('abcdef\n'));
    const stdout = await run(fs, `
      const fs=require('node:fs'),fd=fs.openSync('/input','r'),first=Buffer.alloc(2),second=Buffer.alloc(3),buffers=[first,second];
      const read=async (...args)=>{
        let returned=false;
        buffers.forEach(buffer=>buffer.fill('.'));
        const pending=new Promise((resolve,reject)=>fs.readv(fd,buffers,...args,(error,count,actual)=>{
          if(error)return reject(error);
          console.log(returned,count,actual===buffers,actual[0]===first,actual[1]===second,JSON.stringify(actual.join('|')));resolve();
        }));
        returned=true;await pending;
      };
      await read(1);await read();await read(null);await read();fs.closeSync(fd);
      let returned=false;
      const pending=new Promise(resolve=>fs.readv(fd,buffers,(error,count,actual)=>{
        console.log(returned,error.code,count,actual===buffers);resolve();
      }));
      returned=true;await pending;
    `);
    assert.equal(stdout, 'true 5 true true true "bc|def"\ntrue 5 true true true "ab|cde"\ntrue 2 true true true "f\\n|..."\ntrue 0 true true true "..|..."\ntrue EBADF 0 true\n');
  } finally { await fs.destroy(); }
});

for (const api of ['sync', 'callback', 'handle']) {
  test(`${api} vector reads stop on a partial buffer and advance only the sequential cursor`, async t => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/input', Buffer.from('abcdefghijk'));
      const reads: { position: bigint; length: number }[] = [];
      const read = fs.read.bind(fs);
      t.mock.method(fs, 'read', (...[ino, fh, position, length, options]: Parameters<typeof read>) => {
        reads.push({ position, length });
        return read(ino, fh, position, Math.min(length, 2), options);
      });
      const stdout = await run(fs, `
        const fs=require('node:fs'),handle=await fs.promises.open('/input','r'),fd=handle.fd;
        const buffers=[Buffer.alloc(1),Buffer.alloc(4,'.'),Buffer.alloc(1,'.')];
        const read=async position=>{
          if('${api}'==='sync')return fs.readvSync(fd,buffers,position);
          if('${api}'==='handle'){
            const result=await handle.readv(buffers,position);
            if(result.buffers!==buffers)throw new Error('lost buffers');return result.bytesRead;
          }
          return new Promise((resolve,reject)=>fs.readv(fd,buffers,position,(error,count,actual)=>{
            if(error)return reject(error);
            if(actual!==buffers)return reject(new Error('lost buffers'));resolve(count);
          }));
        };
        console.log(await read(5),buffers.join('|'));console.log(await read(null),buffers.join('|'));
        const byte=Buffer.alloc(1);fs.readSync(fd,byte);console.log(byte.toString());await handle.close();
      `);
      assert.equal(stdout, '3 f|gh..|.\n3 a|bc..|.\nd\n');
      assert.deepEqual(reads, [
        { position: 5n, length: 1 }, { position: 6n, length: 4 },
        { position: 0n, length: 1 }, { position: 1n, length: 4 }, { position: 3n, length: 1 },
      ]);
    } finally { await fs.destroy(); }
  });
}

test('vector reads validate every buffer before reading and accept empty vectors', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input', Buffer.from('abcdef\n'));
    const stdout = await run(fs, `
      const fs=require('node:fs'),handle=await fs.promises.open('/input','r'),fd=handle.fd,byte=Buffer.alloc(1,'.');
      for(const buffers of [null,byte,[byte,'bad'],[byte,new ArrayBuffer(2)]]){
        for(const read of [()=>fs.readvSync(fd,buffers),()=>fs.readv(fd,buffers,()=>{throw new Error('unexpected callback');}),()=>handle.readv(buffers)]){
          try{await read();throw new Error('invalid buffers accepted');}catch(error){if(!(error instanceof TypeError))throw error;}
        }
      }
      console.log(byte.toString(),fs.readvSync(fd,[]),fs.readvSync(fd,[Buffer.alloc(0)],3));
      fs.readSync(fd,byte);console.log(byte.toString());await handle.close();
    `);
    assert.equal(stdout, '. 0 0\na\n');
  } finally { await fs.destroy(); }
});
