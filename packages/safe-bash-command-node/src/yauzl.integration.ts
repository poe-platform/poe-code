import assert from 'node:assert/strict';
import { builtinModules } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createMemoryFuseFileSystem, toByteSource, type FuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createZipCodec } from '@poe-code/office-package/zip';
import { createNodeCommand } from './index.js';

const libraries=await Promise.all(['yauzl','yazl'].map(async name=>{
  const {outputFiles}=await build({
    stdin:{contents:`module.exports=require(${JSON.stringify(name)})`,resolveDir:fileURLToPath(new URL('..',import.meta.url))},
    bundle:true,write:false,format:'cjs',platform:'node',target:'es2022',minify:true,external:[...builtinModules,'node:*'],
  });
  return {[name]:async()=>({source:outputFiles[0]!.text,names:[]})};
}));

for(const zip64 of [false,true])test(`prepared Yazl and Yauzl roundtrip virtual ZIP${zip64?'64':''} files and close failed readers`,async()=>{
  const memory=createMemoryFuseFileSystem();let stderr='',stdout='',opened=0,released=0;
  const fs=new Proxy(memory,{get(target,key){
    if(key==='open')return async(...args:Parameters<FuseFileSystem['open']>)=>{const handle=await target.open(...args);opened++;return handle;};
    if(key==='openSnapshot')return async(...args:Parameters<NonNullable<FuseFileSystem['openSnapshot']>>)=>{const handle=await target.openSnapshot!(...args);opened++;return handle;};
    if(key==='create')return async(...args:Parameters<NonNullable<FuseFileSystem['create']>>)=>{const entry=await target.create!(...args);opened++;return entry;};
    if(key==='release')return async(...args:Parameters<FuseFileSystem['release']>)=>{released++;return target.release(...args);};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  try {
    const result=await createNodeCommand({libraries,limits:{operations:10000}}).execute({
      command:'node',args:['--input-type=module','-e',`
        const fs=require('fs'),{ZipFile}=require('yazl'),yauzl=require('yauzl'),a=require('assert/strict');
        fs.writeFileSync('/source.txt','café 😀 '.repeat(10000));
        const zip=new ZipFile(),complete=require('stream/promises').pipeline(zip.outputStream,fs.createWriteStream('/archive.zip'));
        zip.addFile('/source.txt','nested/日本語.txt');zip.addBuffer(Buffer.from([0,128,255,42]),'bytes.bin',{compress:false});
        zip.addBuffer(Buffer.alloc(0),'empty');zip.end({forceZip64Format:${zip64},comment:'Prepared archive'});await complete;
        const open=(method,input,options={})=>new Promise((resolve,reject)=>yauzl[method](input,{lazyEntries:true,...options},(error,archive)=>error?reject(error):resolve(archive)));
        const read=async archive=>{
          const entries=new Map();
          await new Promise((resolve,reject)=>{
            archive.on('error',reject);archive.on('end',resolve);
            archive.on('entry',entry=>archive.openReadStream(entry,async(error,stream)=>{
              if(error)return reject(error);
              try{const chunks=[];for await(const chunk of stream)chunks.push(chunk);entries.set(entry.fileName,Buffer.concat(chunks));archive.readEntry();}catch(error){reject(error);}
            }));archive.readEntry();
          });return entries;
        };
        for(const [method,input] of [['open','/archive.zip'],['fromBuffer',fs.readFileSync('/archive.zip')]]){
          const archive=await open(method,input),entries=await read(archive);
          a.equal(entries.size,3);a.equal(entries.get('nested/日本語.txt').toString(),'café 😀 '.repeat(10000));
          a.equal(entries.get('bytes.bin').toString('hex'),'0080ff2a');a.equal(entries.get('empty').length,0);
          a.equal(archive.comment,'Prepared archive');archive.close();console.log(method+' verified');
        }
        fs.writeFileSync('/invalid.zip',fs.readFileSync('/archive.zip').subarray(0,20));
        for(const path of ['/invalid.zip','/missing.zip']){
          try{await open('open',path);throw new Error('accepted invalid ZIP');}catch(error){if(error.message==='accepted invalid ZIP')throw error;}
        }
        const early=await open('open','/archive.zip');const closed=new Promise(resolve=>early.once('close',resolve));early.close();await closed;
        const fd=fs.openSync('/archive.zip');const borrowed=await open('fromFd',fd,{autoClose:false});await read(borrowed);
        a.ok(fs.fstatSync(fd).size>0);fs.closeSync(fd);console.log('early close and caller-owned descriptor');
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);assert.equal(stdout,'open verified\nfromBuffer verified\nearly close and caller-owned descriptor\n');
    assert.equal(released,opened);
    const codec=createZipCodec(undefined,{zip64:true}),signal=new AbortController().signal;
    const limits={maxArchiveBytes:500000,maxEntryBytes:200000,maxTotalBytes:500000,maxMembers:10,maxPathBytes:256,maxDepth:16,maxPaxBytes:1024,maxTextBytes:1024,chunkSize:4096};
    const archive=await codec.readZipArchive(await readFuseFile(memory,'/archive.zip'),limits,signal),entries=new Map<string,Uint8Array>();
    for(const entry of archive.entries){const chunks:Uint8Array[]=[];for await(const chunk of codec.decodeZipEntry(entry,limits,signal))chunks.push(chunk);entries.set(entry.name,Buffer.concat(chunks));}
    assert.equal(new TextDecoder().decode(entries.get('nested/日本語.txt')),'café 😀 '.repeat(10000));
    assert.deepEqual(entries.get('bytes.bin'),Buffer.from([0,128,255,42]));assert.equal(entries.get('empty')!.length,0);
  } finally {await memory.destroy();}
});
