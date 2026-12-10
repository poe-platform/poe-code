import assert from 'node:assert/strict';
import { builtinModules } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { parseString } from '@fast-csv/parse';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

const libraries=await Promise.all(['@fast-csv/parse','@fast-csv/format'].map(async name=>{
  const {outputFiles}=await build({stdin:{contents:`module.exports=require(${JSON.stringify(name)})`,resolveDir:fileURLToPath(new URL('..',import.meta.url))},bundle:true,write:false,format:'cjs',platform:'node',target:'es2022',minify:true,external:[...builtinModules,'node:*']});
  return {[name]:async()=>({source:outputFiles[0]!.text,names:[]})};
}));
const rows=[{name:'café, 😀',value:'line1\nline2'},{name:'"quoted"',value:'42'},{name:'日本語',value:''}];
test('Fast CSV formats and parses quoted Unicode rows through virtual files and tiny reads',async()=>{
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try{
    const result=await createNodeCommand({libraries}).execute({
      command:'node',args:['--input-type=module','-e',`
        const format=require('@fast-csv/format'),parse=require('@fast-csv/parse'),fs=require('fs'),a=require('assert/strict');
        const expected=${JSON.stringify(rows)};
        await require('stream/promises').finished(format.writeToPath('/data.csv',expected,{headers:true,writeBOM:true,rowDelimiter:'\\r\\n'}));
        const collect=stream=>new Promise((resolve,reject)=>{const rows=[];stream.on('data',row=>rows.push(row)).on('end',()=>resolve(rows)).on('error',reject);});
        const file=await collect(parse.parseFile('/data.csv',{headers:true}));a.equal(JSON.stringify(file),JSON.stringify(expected));
        const parser=parse.parse({headers:true}).transform((row,callback)=>setImmediate(()=>callback(null,{...row,name:row.name.toUpperCase()})));
        const parsed=collect(parser);await require('stream/promises').pipeline(fs.createReadStream('/data.csv',{highWaterMark:3}),parser);
        a.equal(JSON.stringify(await parsed),JSON.stringify(expected.map(row=>({...row,name:row.name.toUpperCase()}))));
        a.equal(await format.writeToString(expected,{headers:true}),fs.readFileSync('/data.csv','utf8').slice(1).split('\\r\\n').join('\\n'));
        console.log('CSV file and stream roundtrip');
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);assert.equal(stdout,'CSV file and stream roundtrip\n');
    const text=new TextDecoder().decode(await readFuseFile(fs,'/data.csv'));
    const actual=await new Promise<unknown[]>((resolve,reject)=>{const rows:unknown[]=[];parseString(text,{headers:true}).on('data',row=>rows.push(row)).on('end',()=>resolve(rows)).on('error',reject);});
    assert.deepEqual(actual,rows);
  }finally{await fs.destroy();}
});

test('Fast CSV rejects malformed rows and missing virtual files and recovers in the same invocation',async()=>{
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try{
    const result=await createNodeCommand({libraries}).execute({
      command:'node',args:['--input-type=module','-e',`
        const parse=require('@fast-csv/parse'),a=require('assert/strict');
        const collect=stream=>new Promise((resolve,reject)=>{const rows=[];stream.on('data',row=>rows.push(row)).on('end',()=>resolve(rows)).on('error',reject);});
        for(const text of ['name,name\\na,b','a,b\\n1,2,3','a,b\\n"unterminated,2']){
          try{await collect(parse.parseString(text,{headers:true}));throw new Error('malformed CSV accepted');}catch(error){a.ok(error.message!=='malformed CSV accepted');}
        }
        try{const parser=parse.parse({headers:true});await Promise.all([collect(parser),require('stream/promises').pipeline(require('fs').createReadStream('/missing'),parser)]);throw new Error('missing CSV accepted');}catch(error){a.equal(error.code,'ENOENT');}
        a.equal((await collect(parse.parseString('name,value\\ncafé,42',{headers:true})))[0].name,'café');console.log('CSV errors and recovery');
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);assert.equal(stdout,'CSV errors and recovery\n');
  }finally{await fs.destroy();}
});
