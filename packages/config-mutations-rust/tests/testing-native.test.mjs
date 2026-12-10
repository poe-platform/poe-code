import {readFuseFile,writeFuseFile,readFuseDirectory} from '@poe-code/safe-fs/runtime-core';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as reference from '../../config-mutations/dist/testing/index.js';
test('testing export matches SDK codecs and symbols with no production SDK',async()=>{
 const rust=await import('@poe-code/config-mutations-rust/testing');assert.deepEqual(Object.keys(rust).sort(),Object.keys(reference).sort());
 for(const [parse,serialize,source]of [['parseJson','serializeJson','{ // comment\n"enabled":true}'],['parseToml','serializeToml','enabled=true\n'],['parseYaml','serializeYaml','enabled: true\n']]){assert.deepEqual(rust[parse](source),reference[parse](source));assert.equal(rust[serialize]({enabled:true,nested:{keep:'🦀'}}),reference[serialize]({enabled:true,nested:{keep:'🦀'}}));}
});
test('public JSON testing parser matches duplicate prototype fields, nested values and own descriptors',async()=>{
 const {parseJson}=await import('@poe-code/config-mutations-rust/testing');
 const values=['null','1','false','"text"','[]','{}','{"__proto__":null}','{"__proto__":null,"__proto__":1}','{"__proto__":{"__proto__":null}}'];
 for(const first of values)for(const second of values){
  const object=`{"8":8,"__proto__":${first},"2":2,"__proto__":${second},"kept":{"__proto__":${first},"other":1}}`;
  for(const source of [object,`{ // nested\n "nested":${object},"array":[${object}],}`]){
   const actual=parseJson(source),expected=reference.parseJson(source);
   assert.deepEqual(actual,expected,source);
   assert.deepEqual(Object.getOwnPropertyDescriptors(actual),Object.getOwnPropertyDescriptors(expected),source);
   assert.equal(Object.getPrototypeOf(actual),Object.prototype);
  }
 }
 assert.deepEqual(parseJson('{"\\u005f_proto__":null,"__proto__":3}'),reference.parseJson('{"\\u005f_proto__":null,"__proto__":3}'));
});
test('native memory factory seeds paths, rejects exclusive collisions and preserves bytes',async t=>{
 const {createMockFs}=await import('@poe-code/config-mutations-rust/testing');
 for(const create of [createMockFs,reference.createMockFs]){
  const fs=await create({'~/config/file':'café 🦀','/absolute':'external'},'/home/k');t.after(()=>fs.destroy());
  assert.deepEqual(await readFuseFile(fs,'/home/k/config/file'),new TextEncoder().encode('café 🦀'));
  await assert.rejects(writeFuseFile(fs,'/home/k/config/file',new Uint8Array(),{flag:'wx'}),{code:'EEXIST'});
  const source=new TextEncoder().encode('!café 🦀?');
  await writeFuseFile(fs,'/home/k/config/file',source.subarray(1,source.length-1));
  assert.equal(new TextDecoder().decode(await readFuseFile(fs,'/home/k/config/file')),'café 🦀');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs,'/absolute')),'external');
 }
});
test('native seeded storage runs the full Rust mutation SDK without physical fixture files',async t=>{
 const {createMockFs,parseJson}=await import('@poe-code/config-mutations-rust/testing'),{runMutations,configMutation,fileMutation}=await import('@poe-code/config-mutations-rust');const fs=await createMockFs();t.after(()=>fs.destroy());
 await runMutations([fileMutation.ensureDirectory({path:'~/config'}),configMutation.merge({target:'~/config/agent.json',value:{enabled:true}}),fileMutation.backup({target:'~/config/agent.json',once:true}),configMutation.transform({target:'~/config/agent.json',transform:doc=>({content:{...doc,enabled:false},changed:true})}),fileMutation.restoreBackup({target:'~/config/agent.json'})],{fs,homeDir:'/home/test'});
 assert.deepEqual(parseJson(new TextDecoder().decode(await readFuseFile(fs,'/home/test/config/agent.json'))),{enabled:true});assert.deepEqual((await readFuseDirectory(fs,'/home/test/config')).map(entry=>new TextDecoder().decode(entry.name)),['agent.json']);
});
