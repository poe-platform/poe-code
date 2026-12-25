import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource, type FuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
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

test('writevSync gathers byte views in order and preserves explicit versus implicit positions', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/output', Buffer.from('abcdef\n'));
    const stdout = await run(fs, `
      import {openSync,writevSync,readFileSync,closeSync} from 'node:fs';
      const fd=openSync('/output','r+');
      console.log(writevSync(fd,[Buffer.from('XY'),Buffer.from('Z')],1));
      console.log(JSON.stringify(readFileSync('/output','utf8')));
      const storage=new Uint8Array([45,49,50,51,52,45]);
      console.log(writevSync(fd,[new DataView(storage.buffer,1,2),Buffer.alloc(0),new Uint16Array(storage.buffer,2,1)]));
      console.log(writevSync(fd,[Buffer.from('!')],null));
      closeSync(fd);
    `);
    assert.equal(stdout, '3\n"aXYZef\\n"\n4\n1\n');
    assert.equal(Buffer.from(await readFuseFile(fs, '/output')).toString(), '1223!f\n');
  } finally { await fs.destroy(); }
});

test('callback writev is deferred and returns the original buffers with either position overload', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const stdout = await run(fs, `
      const fs=require('node:fs'),fd=fs.openSync('/output','w+'),buffers=[Buffer.from('XY'),Buffer.from('Z')];
      const write=async (...args)=>{
        let returned=false;
        const pending=new Promise((resolve,reject)=>fs.writev(fd,buffers,...args,(error,count,actual)=>{
          if(error)return reject(error);
          console.log(returned,count,actual===buffers,actual[0]===buffers[0]);resolve();
        }));
        returned=true;await pending;
      };
      await write(1);await write();await write(null);fs.closeSync(fd);
      let returned=false;
      const pending=new Promise(resolve=>fs.writev(fd,buffers,(error,count,actual)=>{
        console.log(returned,error.code,count,actual===buffers);resolve();
      }));
      returned=true;await pending;
    `);
    assert.equal(stdout, 'true 3 true true\n'.repeat(3) + 'true EBADF 0 true\n');
    assert.equal(Buffer.from(await readFuseFile(fs, '/output')).toString(), 'XYZXYZ');
  } finally { await fs.destroy(); }
});

test('FileHandle.writev returns original buffers, shares the cursor and rejects closed handles', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/output', Buffer.from('abcdef\n'));
    const stdout = await run(fs, `
      const fs=require('node:fs'),handle=await fs.promises.open('/output','r+');
      const buffers=[Buffer.from('XY'),Buffer.from('Z')];
      const result=await handle.writev(buffers,1);
      console.log(result.bytesWritten,result.buffers===buffers,JSON.stringify(fs.readFileSync('/output','utf8')));
      console.log((await handle.writev(buffers)).bytesWritten);
      console.log((await handle.writev([Buffer.from('!')],null)).bytesWritten);
      await handle.close();
      try{await handle.writev(buffers);}catch(error){console.log(error.code);}
    `);
    assert.equal(stdout, '3 true "aXYZef\\n"\n3\n1\nEBADF\n');
    assert.equal(Buffer.from(await readFuseFile(fs, '/output')).toString(), 'XYZ!ef\n');
  } finally { await fs.destroy(); }
});

for (const api of ['sync', 'callback', 'handle']) {
  test(`${api} vector writes stop on a partial buffer and advance only the sequential cursor`, async () => {
    const memory = createMemoryFuseFileSystem();
    const writes: { position: bigint; bytes: string }[] = [];
    const fs = new Proxy(memory, { get(target, property) {
      if (property === 'write') return (...[ino, fh, position, bytes, options]: Parameters<NonNullable<FuseFileSystem['write']>>) => {
        writes.push({ position, bytes: Buffer.from(bytes).toString() });
        return target.write!(ino, fh, position, bytes.subarray(0, 2), options);
      };
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    try {
      const stdout = await run(fs, `
        const fs=require('node:fs'),handle=await fs.promises.open('/output','w+'),fd=handle.fd;
        const buffers=[Buffer.from('A'),Buffer.from('BCDE'),Buffer.from('F')];
        const write=async position=>{
          if('${api}'==='sync')return fs.writevSync(fd,buffers,position);
          if('${api}'==='handle'){
            const result=await handle.writev(buffers,position);
            if(result.buffers!==buffers)throw new Error('lost buffers');return result.bytesWritten;
          }
          return new Promise((resolve,reject)=>fs.writev(fd,buffers,position,(error,count,actual)=>{
            if(error)return reject(error);
            if(actual!==buffers)return reject(new Error('lost buffers'));resolve(count);
          }));
        };
        console.log(await write(5));console.log(await write(null));
        fs.writeSync(fd,'!');await handle.close();
      `);
      assert.equal(stdout, '3\n3\n');
      assert.deepEqual(writes, [
        { position: 5n, bytes: 'A' }, { position: 6n, bytes: 'BCDE' },
        { position: 0n, bytes: 'A' }, { position: 1n, bytes: 'BCDE' }, { position: 3n, bytes: '!' },
      ]);
      assert.equal(Buffer.from(await readFuseFile(memory, '/output')).toString(), 'ABC!\0ABC');
    } finally { await memory.destroy(); }
  });
}

test('vector writes validate every buffer before writing and support empty vectors and append descriptors', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/output', Buffer.from('KEEP'));
    const stdout = await run(fs, `
      const fs=require('node:fs'),handle=await fs.promises.open('/output','r+'),fd=handle.fd;
      for(const buffers of [null,Buffer.from('X'),[Buffer.from('X'),'bad'],[Buffer.from('X'),new ArrayBuffer(2)]]){
        for(const write of [()=>fs.writevSync(fd,buffers),()=>fs.writev(fd,buffers,()=>{throw new Error('unexpected callback');}),()=>handle.writev(buffers)]){
          try{await write();throw new Error('invalid buffers accepted');}catch(error){if(!(error instanceof TypeError))throw error;}
        }
      }
      console.log(fs.writevSync(fd,[]),fs.writevSync(fd,[Buffer.alloc(0)],3),fs.readFileSync('/output','utf8'));
      fs.writeSync(fd,'!');await handle.close();
      const append=await fs.promises.open('/output','a');
      console.log((await append.writev([Buffer.from('X'),Buffer.from('Y')],0)).bytesWritten);
      await append.close();
    `);
    assert.equal(stdout, '0 0 KEEP\n2\n');
    assert.equal(Buffer.from(await readFuseFile(fs, '/output')).toString(), '!EEPXY');
  } finally { await fs.destroy(); }
});
