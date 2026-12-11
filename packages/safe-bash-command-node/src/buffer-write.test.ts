// Frozen Node 22.22.0 oracle: the guest implements Node 22; newer hosts change edge cases.
import node22 from "./fixtures/buffer-write-node22.json" with { type: "json" };
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source:string,options?:NodeCommandsOptions){
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try{
    const result=await createNodeCommand(options).execute({
      command:'node',args:['--input-type=module','-e',source],fs,cwd:'/',env:{},signal:new AbortController().signal,
      stdin:toByteSource(''),stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},
      stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    return {...result,stdout,stderr};
  }finally{await fs.destroy();}
}

test('Buffer.write matches native Node truncation across text and binary encodings',async()=>{
  function probe(){
    const rows=[];
    for(const [encoding,text] of [
      ['utf8','café 😀 \ud800Ω'],['utf-8','😀é'],['UTF8','café'],['utf16le','café 😀'],['ucs2','😀é'],
      ['latin1','café 😀'],['ascii','café 😀'],['hex','00ff802abcdeff?'],
      ['base64','AP+AKg=='],['base64url','AP-AKg'],['base64','! A P _ A K g ==ignored'],
      ['hex','İffŁ'],['base64','YŁ=='],['base64','Y😀Q=='],['base64url','abc'],['hex','abc'],
    ])for(let length=0;length<=9;length++){
      const storage=Buffer.alloc(14,127),view=storage.subarray(2,12);
      const written=view.write(text!,1,length,encoding as BufferEncoding);
      rows.push({encoding,length,written,hex:storage.toString('hex')});
    }
    return rows;
  }
  const result=await run(`console.log(JSON.stringify((${probe.toString()})()));`);
  assert.equal(result.exitCode,0,result.stderr);
  const actual=JSON.parse(result.stdout),expected=node22;assert.equal(actual.length,expected.length);
  for(let i=0;i<expected.length;i++)assert.deepEqual(actual[i],expected[i]);
});

test('Buffer.write overloads and invalid arguments match native Node without unintended writes',async()=>{
  function probe(){
    const rows=[];
    for(const args of [
      [null],[42],['x',null],['x',NaN],['x',-1],['x',0.5],['x',4],['x',5],
      ['x',0,-1],['x',0,NaN],['x',0,0.5],['x',0,8],['x','utf8'],['x',1,'utf8'],
      ['ff',0,1,'hex'],['x',0,1,'bogus'],['',0,0,'bogus'],['',4,0,'bogus'],
      ['x',undefined,1,'hex'],['x',0,1,0],['x',0,1,false],['x',0,1,{}],['x','utf8',1],
      ['x',0,null],['x',0,Infinity],['x',Infinity],['x',0,1,null],['x'],['x',0,0,'utf8'],
    ]){
      const bytes=Buffer.alloc(4,127);
      try{const written=Reflect.apply(bytes.write,bytes,args);rows.push({written,hex:bytes.toString('hex')});}
      catch(error){const failure=error as Error&{code?:string};rows.push({name:failure.name,code:failure.code,hex:bytes.toString('hex')});}
    }
    return rows;
  }
  const result=await run(`console.log(JSON.stringify((${probe.toString()})()));`);
  assert.equal(result.exitCode,0,result.stderr);
  const actual=JSON.parse(result.stdout),expected=probe();assert.equal(actual.length,expected.length);
  for(let i=0;i<expected.length;i++)assert.deepEqual(actual[i],expected[i],String(i));
});

test('Buffer.write encodes only the writable prefix within the operation byte budget',async()=>{
  const result=await run(`
    const large=Buffer.alloc(1000);
    console.log(large.write('x'),large[0]);
    const bytes=Buffer.alloc(4,127);
    console.log(bytes.write('é'.repeat(10000),0,1),bytes[0]);
    console.log(bytes.write('a'.repeat(10000),0,1),bytes[0]);
    console.log(bytes.write('ff'.repeat(10000),0,1,'hex'),bytes[0]);
    console.log(bytes.write('!'.repeat(10000)+'AP+AKg==',0,1,'base64'),bytes[0]);
  `,{limits:{fileBytes:8}});
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'1 120\n0 127\n1 97\n1 255\n1 0\n');
});

test('catching a Buffer.write encoding limit cannot turn it into a successful invocation',async()=>{
  const result=await run(`try{Buffer.alloc(16).write('123456789');}catch{}`,{limits:{fileBytes:8}});
  assert.equal(result.exitCode,1);
  assert.match(result.stderr,/encoding limit exceeded/);
});
