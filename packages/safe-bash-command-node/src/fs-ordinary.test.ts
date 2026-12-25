import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand, type NodeLimits } from './index.js';

async function run(source: string, limits: Partial<NodeLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand({ limits }).execute({
      command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    const output = await readFuseFile(fs, '/output').catch(() => undefined);
    return { ...result, stdout, stderr, output: output && new TextDecoder().decode(output) };
  } finally { await fs.destroy(); }
}

test('ordinary filesystem mutations preserve bytes, flags and callback completion', async () => {
  const result = await run(`
    const fs=require('fs');
    fs.writeFileSync('/source','a');
    fs.writeFileSync('/source','b',{flag:'a',encoding:'utf8'});
    fs.appendFileSync('/source','c');
    await fs.promises.appendFile('/source','d');
    await new Promise((resolve,reject)=>fs.writeFile('/source','e',{flag:'a'},e=>e?reject(e):resolve()));
    await new Promise((resolve,reject)=>fs.appendFile('/source','f',e=>e?reject(e):resolve()));
    fs.copyFileSync('/source','/copy');
    try{fs.copyFileSync('/source','/copy',fs.constants.COPYFILE_EXCL);}catch(e){console.log(e.code);}
    await fs.promises.rename('/copy','/output');
    await fs.promises.copyFile('/output','/again');
    await new Promise((resolve,reject)=>fs.rename('/again','/renamed',e=>e?reject(e):resolve()));
    await new Promise((resolve,reject)=>fs.copyFile('/renamed','/last',e=>e?reject(e):resolve()));
    console.log(fs.readFileSync('/last','utf8'),fs.existsSync('/copy'));
    try{await fs.promises.rename('/missing','/output');}catch(e){console.log(e.code);}
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'EEXIST\nabcdef false\nENOENT\n');
  assert.equal(result.output, 'abcdef');
});

test('invalid write encodings preserve TypeError codes without opening the destination', async () => {
  const result = await run(`
    const fs=require('node:fs');
    fs.writeFileSync('/output','KEEP');
    for(const write of [
      ()=>fs.writeFileSync('/output','abc','bogus-encoding'),
      ()=>fs.writeFileSync('/output','abc',{encoding:'bogus-encoding'}),
      ()=>fs.writeFile('/output','abc','bogus-encoding',()=>{throw new Error('unexpected callback');}),
      ()=>fs.promises.writeFile('/output','abc','bogus-encoding'),
      ()=>fs.writeFileSync('/missing','abc','bogus-encoding'),
    ]){
      try{await write();throw new Error('accepted invalid encoding');}
      catch(error){console.log(error instanceof TypeError,error.name,error.code);}
    }
    console.log(fs.existsSync('/missing'));
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'true TypeError ERR_INVALID_ARG_VALUE\n'.repeat(5) + 'false\n');
  assert.equal(result.output, 'KEEP');
});

test('file writes preserve supported encoding bytes', async () => {
  const result = await run(`
    const fs=require('node:fs');
    for(const [encoding,text] of [
      ['utf8','café 😀'],['utf16le','café 😀'],['latin1','café'],['ascii','ABC'],
      ['base64','AP+AQQ=='],['base64url','AP-AQQ'],['hex','00ff8041'],
    ]){
      fs.writeFileSync('/output',text,{encoding});
      console.log(fs.readFileSync('/output').toString('hex'));
    }
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '636166c3a920f09f9880\n630061006600e90020003dd800de\n636166e9\n414243\n' + '00ff8041\n'.repeat(3));
});

test('promise file handles share descriptor positions, support positional IO and close ownership', async () => {
  const result = await run(`
    const fs=require('fs'),h=await fs.promises.open('/output','w+');
    console.log((await h.write('abc')).bytesWritten);
    const buffer=Buffer.alloc(2),read=await h.read(buffer,0,2,0);
    console.log(read.bytesRead,read.buffer===buffer,buffer.toString());
    await h.writeFile('d');
    console.log((await h.stat({bigint:true})).size.toString());
    await h.close();await h.close();console.log(h.fd);
    try{await h.readFile();}catch(e){console.log(e.code);}
    const reader=await fs.promises.open('/output');
    console.log(await reader.readFile('utf8'));await reader.close();
    const appender=await fs.promises.open('/output','a');await appender.appendFile('e');await appender.close();
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '3\n2 true ab\n4\n-1\nEBADF\nabcd\n');
  assert.equal(result.output, 'abcde');
});

test('promise buffer writes accept options and preserve view identity and descriptor positions', async t => {
  let elapsed = performance.now();
  t.mock.method(performance, 'now', () => elapsed += 21);
  const cases = [
    { args: '[{offset:1,length:3,position:2}]', count: 3, output: 'Z.ABC.' },
    { args: '[{offset:2,position:2}]', count: 3, output: 'Z.BC1.' },
    { args: '[{}]', count: 5, output: '0ABC1Z' },
    { args: '[{offset:2,length:0}]', count: 0, output: 'Z.....' },
    { args: '[{offset:5}]', count: 0, output: 'Z.....' },
    { args: '[{length:2,position:0}]', count: 2, output: 'ZA....' },
    { args: '[{offset:null,length:null,position:null}]', count: 5, output: '0ABC1Z' },
    { args: '[{length:"ignored",position:"ignored"}]', count: 5, output: '0ABC1Z' },
    { args: '[1,3,2]', count: 3, output: 'Z.ABC.' },
    { args: '[]', count: 5, output: '0ABC1Z' },
    { args: '[null]', count: 5, output: '0ABC1Z' },
  ];
  const result = await run(`
    const fs=require('fs');
    const storage=new Uint8Array([45,48,65,66,67,49,45]);
    for(const buffer of [Buffer.from('0ABC1'),new Uint8Array(storage.buffer,1,5),new DataView(storage.buffer,1,5)]){
      for(const args of [${cases.map(({ args }) => args).join(',')}]){
        fs.writeFileSync('/output','......');
        const handle=await fs.promises.open('/output','r+');
        try{
          const result=await handle.write(buffer,...args);
          await handle.write('Z');
          console.log(result.bytesWritten,result.buffer===buffer,fs.readFileSync('/output','utf8'));
        }finally{await handle.close();}
      }
    }
    const bytes=new Uint8Array([45,45,48,65,66,67,49,45]);
    const words=new Uint16Array(bytes.buffer,2,2);
    const handle=await fs.promises.open('/output','w');
    const result=await handle.write(words,{offset:1,length:3});
    console.log(result.bytesWritten,result.buffer===words);
    await handle.close();
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, cases.map(({ count, output }) => `${count} true ${output}\n`).join('').repeat(3) + '3 true\n');
  assert.equal(result.output, 'ABC');
});

test('file byte transfers remain synchronous when a host scheduling turn is due', async t => {
  let elapsed = performance.now();
  t.mock.method(performance, 'now', () => elapsed += 21);
  const result = await run(`
    const fs = require('fs');
    const handle = await fs.promises.open('/output', 'w');
    const bytes = Buffer.from('abc');
    for (let i = 0; i < 256; i++) await handle.write(bytes);
    await handle.close();
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output, 'abc'.repeat(256));
});

test('promise write options reject invalid ranges without changing data or the cursor', async () => {
  const result = await run(`
    const fs=require('fs');fs.writeFileSync('/output','......');
    const handle=await fs.promises.open('/output','r+');
    const buffer=Buffer.from('ABC');
    for(const options of [
      {offset:-1},{offset:0.5},{offset:'1'},{offset:4},
      {length:-1},{length:0.5},{length:4},{offset:2,length:2},
      {position:0.5},{position:Infinity},
    ]){
      try{await handle.write(buffer,options);throw new Error('accepted invalid options');}
      catch(error){if(!(error instanceof RangeError || error instanceof TypeError))throw error;}
    }
    const empty=Buffer.alloc(0),result=await handle.write(empty,{});
    console.log(result.bytesWritten,result.buffer===empty,fs.readFileSync('/output','utf8'));
    await handle.write('Z');await handle.close();
    try{await handle.write(buffer,{});}catch(error){console.log(error.code);}
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '0 true ......\nEBADF\n');
  assert.equal(result.output, 'Z.....');
});

test('promise write options cannot suppress descriptor byte limits', async () => {
  const result = await run(`
    const fs=require('fs');fs.writeFileSync('/output','KEEP');
    const handle=await fs.promises.open('/output','r+');
    try{await handle.write(Buffer.alloc(7,65),{offset:1,length:5,position:0});}
    catch{}finally{await handle.close();}
  `, { fileBytes: 4 });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /file limit exceeded/);
  assert.equal(result.output, 'KEEP');
});

test('recursive directory reads and BigInt metadata work through sync, callback and promise APIs', async () => {
  const result = await run(`
    const fs=require('fs');fs.mkdirSync('/tree/sub',{recursive:true});fs.writeFileSync('/tree/sub/file','x');
    console.log(fs.readdirSync('/tree',{recursive:true}).sort().join(','));
    const entries=await fs.promises.readdir('/tree',{recursive:true,withFileTypes:true});
    console.log(entries.map(e=>e.parentPath+'/'+e.name+':'+e.isFile()).sort().join(','));
    console.log(await new Promise((resolve,reject)=>fs.readdir('/tree',{recursive:true},(e,r)=>e?reject(e):resolve(r.sort().join(',')))));
    for(const s of [fs.statSync('/tree/sub/file',{bigint:true}),await fs.promises.stat('/tree/sub/file',{bigint:true}),
      await new Promise((resolve,reject)=>fs.stat('/tree/sub/file',{bigint:true},(e,s)=>e?reject(e):resolve(s)))]){
      console.log(typeof s.size,typeof s.mode,s.size.toString(),s.isFile(),typeof s.mtimeNs,s.mtime instanceof Date);
    }
    console.log(typeof fs.statSync('/tree/sub/file').size);
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'sub,sub/file\n/tree/sub/file:true,/tree/sub:false\nsub,sub/file\n'+ 'bigint bigint 1 true bigint true\n'.repeat(3)+'number\n');
});

test('POSIX path helpers implement normalization, parse/format and basename suffixes', async () => {
  const result = await run(`
    const p=require('path');console.log(p.normalize('a//b/../c/'),p.normalize(''));
    console.log(JSON.stringify(p.parse('/a/file.tar.gz')));
    console.log(p.format({dir:'/a',name:'file',ext:'txt'}),p.basename('/a/file.txt','.txt'),p.basename('x','x'));
    console.log(p.join('/a','b'),p.extname('file.txt'));
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'a/c/ .\n{"root":"/","dir":"/a","base":"file.tar.gz","ext":".gz","name":"file.tar"}\n/a/file.txt file \n/a/b .txt\n');
});

test('copying onto the same file preserves data and exclusive copy leaves its destination intact', async () => {
  const result = await run(`
    const fs=require('fs');fs.writeFileSync('/output','retained');
    fs.copyFileSync('/output','/output');
    try{fs.copyFileSync('/output','/output',fs.constants.COPYFILE_EXCL);}catch(e){console.log(e.code);}
    try{fs.copyFileSync('/output','/unsupported',fs.constants.COPYFILE_FICLONE_FORCE);}catch(e){console.log(e.code);}
    console.log(fs.existsSync('/unsupported'));
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'EEXIST\nENOTSUP\nfalse\n');
  assert.equal(result.output, 'retained');
});

test('promise append cannot suppress file size limits and retained data survives the failure', async () => {
  const result = await run(`
    const fs=require('fs');fs.writeFileSync('/output','1234');
    const h=await fs.promises.open('/output','a');
    try{await h.appendFile('5');}catch{}finally{await h.close();}
  `, { fileBytes: 4 });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /file limit exceeded/);
  assert.equal(result.output, '1234');
});

test('recursive directory result growth is bounded even across individually small directories', async () => {
  const result = await run(`
    const fs=require('fs');fs.mkdirSync('/a/b/c/d',{recursive:true});
    try{fs.readdirSync('/a',{recursive:true});}catch{}
  `, { fileBytes: 100 });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /directory limit exceeded/);
});
