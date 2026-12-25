import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {CsvBudget,CsvParser} from './index.js';
import {PythonTextDecoder,PythonTextDecodeError} from './text-decoder.js';

const reference=JSON.parse(readFileSync(new URL('./fixtures/cp950-python314.json',import.meta.url),'utf8')) as {cases:{encoding:string;hex:string;text:string|null}[]};

test('CP950 and Big5 retain distinct CPython mappings and strict errors at every split',()=>{
 for(const row of reference.cases){
  const bytes=Buffer.from(row.hex,'hex');
  for(let split=0;split<=bytes.length;split++){
   const decoder=new PythonTextDecoder(row.encoding);
   const decode=()=>decoder.decode(bytes.subarray(0,split),{stream:true})+decoder.decode(bytes.subarray(split));
   const label=`${row.encoding} ${row.hex} split ${split}`;
   if(row.text===null)assert.throws(decode,PythonTextDecodeError,label);
   else assert.equal(decode(),row.text,label);
  }
 }
});

test('CP950 aliases decode incrementally through both the shared decoder and CSV parser',()=>{
 for(const encoding of ['cp950','950','ms950']){
  const decoder=new PythonTextDecoder(encoding);
  assert.equal(decoder.encoding,'cp950');
  assert.equal(decoder.decode(Uint8Array.of(0xa4),{stream:true}),'');
  assert.equal(decoder.decode(Uint8Array.of(0x40)),'一');
  const b=new CsvBudget({},new AbortController().signal);
  const parser=new CsvParser({encoding},b);
  try{
   const bytes=Buffer.from('a4402ca1452ca3e12cf9d60a','hex');
   const rows=[...bytes].flatMap(byte=>parser.push(Uint8Array.of(byte)));
   rows.push(...parser.end());
   assert.deepEqual(rows,[{cells:['一','‧','€','碁'],line:1}]);
   assert.equal(b.accounting.inputBytes,bytes.length);
   assert.equal(b.accounting.decodedBytes,16);
  }finally{parser.dispose();b.dispose();}
 }
});

test('CSV reports invalid CP950 and Big5 bytes as input errors, including truncated EOF',()=>{
 for(const row of reference.cases.filter(row=>row.text===null)){
  const b=new CsvBudget({},new AbortController().signal);
  const parser=new CsvParser({encoding:row.encoding},b);
  try{
   assert.throws(()=>{parser.push(Buffer.from(row.hex,'hex'));parser.end();},{code:'INPUT'});
  }finally{parser.dispose();b.dispose();}
 }
});

test('CP950 decoding respects CSV input, decoded-byte and character limits',()=>{
 for(const limits of [{inputBytes:1},{decodedBytes:1}]){
  const b=new CsvBudget(limits,new AbortController().signal);
  const parser=new CsvParser({encoding:'cp950'},b);
  try{assert.throws(()=>parser.push(Uint8Array.of(0xa4,0x40)),{code:'LIMIT'});}
  finally{parser.dispose();b.dispose();}
 }
 const b=new CsvBudget({},new AbortController().signal);
 const parser=new CsvParser({encoding:'cp950',fieldCharacters:1},b);
 try{
  assert.deepEqual(parser.push(Uint8Array.of(0xa4,0x40,10)),[{cells:['一'],line:1}]);
  assert.throws(()=>parser.push(Uint8Array.of(0xa4,0x40,0xa4,0x40)),{code:'INPUT'});
 }finally{parser.dispose();b.dispose();}
});
