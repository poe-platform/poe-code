import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

async function run(source: string) {
  const fs = createMemoryFuseFileSystem(); let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test('Buffer paths verify distinct Unicode, case and newline filenames without normalizing them', async () => {
  const result = await run(String.raw`
    const fs=require('node:fs'),a=require('node:assert/strict');
    const expected=new Map([['caf\u00e9.txt','4e464300'],['cafe\u0301.txt','4e464400'],['Case.txt','555050455200'],['case.txt','6c6f77657200'],['line\nbreak.txt','4c494e4500'],['-dash.txt','4441534800']]);
    fs.mkdirSync('extracted');
    for(const [name,hex] of expected)fs.writeFileSync('extracted/'+name,Buffer.from(hex,'hex'));
    const names=fs.readdirSync('extracted',{encoding:'buffer'}).sort(Buffer.compare);
    a.equal(names.length,6);
    for(const raw of names){
      const name=raw.toString('utf8'),path=Buffer.concat([Buffer.from('extracted/'),raw]);
      a.ok(Buffer.from(name,'utf8').equals(raw));
      a.ok(fs.lstatSync(path).isFile());
      a.equal(fs.readFileSync(path).toString('hex'),expected.get(name));
    }
    console.log('verified',names.length);
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'verified 6\n');
});

test('byte paths work across filesystem APIs and are captured before asynchronous caller mutation', async () => {
  const result = await run(`
    const fs=require('fs'),a=require('assert/strict');
    const file=Buffer.from('/file');fs.writeFileSync(file,'original');
    const callback=(fn,...args)=>new Promise((resolve,reject)=>fn(...args,(error,value)=>error?reject(error):resolve(value)));
    const pending=callback(fs.readFile,file,'utf8');file.fill(120);
    a.equal(await pending,'original');
    const bytes=new Uint8Array(Buffer.from('/file'));
    a.equal((await fs.promises.stat(bytes)).size,8);await fs.promises.access(bytes);
    const handle=await fs.promises.open(bytes,'r');a.equal(await handle.readFile('utf8'),'original');await handle.close();
    const output=fs.createWriteStream(Buffer.from('/output'));output.end('stream');await require('stream/promises').finished(output);
    const inputPath=Buffer.from('/output'),input=fs.createReadStream(inputPath);inputPath.fill(120);
    let text='';for await(const chunk of input)text+=chunk;a.equal(text,'stream');
    fs.renameSync(Buffer.from('/output'),Buffer.from('/renamed'));
    fs.copyFileSync(Buffer.from('/renamed'),Buffer.from('/copy'));
    a.equal(fs.readFileSync(Buffer.from('/copy'),'utf8'),'stream');
    fs.unlinkSync(Buffer.from('/copy'));a.equal(fs.existsSync(Buffer.from('/copy')),false);
    console.log('ok');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'ok\n');
});

test('byte path decoding preserves BOM and view boundaries and rejects invalid UTF-8 without aliasing', async () => {
  const result = await run(String.raw`
    const fs=require('fs'),a=require('assert/strict');
    fs.writeFileSync('\ufeffname','bom');fs.writeFileSync('name','plain');
    fs.writeFileSync('\ufffd','replacement');
    const padded=Buffer.from('X\ufeffnameY'),path=padded.subarray(1,padded.length-1);
    a.equal(fs.readFileSync(path,'utf8'),'bom');
    for(const raw of [[255],[192,175],[237,160,128],[226,130]]){
      const bad=Buffer.from(raw);
      a.throws(()=>fs.readFileSync(bad),{code:'ERR_ENCODING_INVALID_ENCODED_DATA'});
      a.throws(()=>fs.writeFileSync(bad,'wrong'),{code:'ERR_ENCODING_INVALID_ENCODED_DATA'});
    }
    a.throws(()=>fs.readFileSync(Buffer.from([0])),TypeError);
    a.equal(fs.readFileSync('\ufffd','utf8'),'replacement');
    a.equal(fs.readFileSync(Buffer.from('name'),'utf8'),'plain');
    console.log('ok');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'ok\n');
});
