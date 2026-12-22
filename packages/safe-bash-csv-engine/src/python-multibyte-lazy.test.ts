import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createContext,runInContext} from 'node:vm';
import {build} from 'esbuild';
import type {PythonTextDecoder} from './text-decoder.js';
import type {pythonMultibyteTables} from './python-multibyte-tables.js';

test('ordinary imports defer both JIS patches and each range is cached independently',async()=>{
 let patches=0;
 const bundle=await build({stdin:{contents:`export {PythonTextDecoder} from './text-decoder.js'; export {pythonMultibyteTables} from './python-multibyte-tables.js';`,resolveDir:new URL('.',import.meta.url).pathname},bundle:true,write:false,platform:'browser',format:'cjs',target:'es2022',plugins:[{
  name:'observe-range-patches',setup(builder){
   builder.onLoad({filter:/codepage-table\.ts$/},args=>({loader:'ts',contents:readFileSync(args.path,'utf8').replace('export function encodeBase64Latin1(bytes:string):string{','export function encodeBase64Latin1(bytes:string):string{recordPatch();')}));
  }
 }]});
 const sandbox=createContext({TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,recordPatch:()=>{patches++;}});
 const exported=runInContext(`(function(){const module={exports:{}};${bundle.outputFiles[0]!.text};return module.exports;})()`,sandbox) as {PythonTextDecoder:typeof PythonTextDecoder;pythonMultibyteTables:typeof pythonMultibyteTables};
 assert.equal(patches,0,'import must not decode or rebuild the JIS tables');
 assert.equal(new exported.PythonTextDecoder('utf-8').decode(Uint8Array.of(65)),'A');
 assert.equal(patches,0,'UTF-8 must not initialize JIS ranges');
 for(const [codec,bytes]of [['euc_jisx0213',[0xc6,0xfc,0xcb,0xdc]],['shift_jisx0213',[0x93,0xfa,0x96,0x7b]]] as const){
  const table=exported.pythonMultibyteTables[codec]!;
  const before:number=patches;
  const range=table.ranges;
  assert.equal(patches,before+1,`${codec} must patch on first access`);
  const patched:number=patches;
  assert.equal(table.ranges,range);
  assert.equal(patches,patched,'repeated access must reuse the patched range');
  assert.equal(exported.pythonMultibyteTables[codec],table,'table identity must stay stable');
  const input=Uint8Array.from(bytes);
  for(let split=0;split<=input.length;split++){
   const decoder=new exported.PythonTextDecoder(codec);
   assert.equal(decoder.decode(input.subarray(0,split),{stream:true})+decoder.decode(input.subarray(split)),'日本');
  }
  const warmed:number=patches;
  for(let i=0;i<1001;i++)assert.equal(new exported.PythonTextDecoder(codec).decode(input),'日本');
  assert.equal(patches,warmed,'repeated decoders must not rebuild ranges');
  const malformed=new exported.PythonTextDecoder(codec);
  assert.equal(malformed.decode(input.subarray(0,1),{stream:true}),'');
  assert.throws(()=>malformed.decode());
  assert.throws(()=>malformed.decode(Uint8Array.of(0)));
  assert.equal(malformed.decode(Uint8Array.of(65)),'A');
 }
});
