import assert from 'node:assert/strict';
import { builtinModules } from 'node:module';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import avro, { type Schema } from 'avsc';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

test('prepared Avro schema serializers match native records including floats, bytes, unions and nested values', async () => {
  const schema: Schema = {type:'record',name:'Reading',fields:[
    {name:'title',type:'string'},{name:'ratio',type:'float'},{name:'measure',type:'double'},
    {name:'bytes',type:'bytes'},{name:'values',type:{type:'array',items:'long'}},
    {name:'tags',type:{type:'map',values:'string'}},{name:'optional',type:['null','string']},
    {name:'detail',type:{type:'record',name:'Detail',fields:[{name:'valid',type:'boolean'},{name:'id',type:{type:'fixed',name:'Id',size:4}}]}},
  ]};
  const { outputFiles } = await build({
    stdin: { contents: 'module.exports=require("avsc/etc/browser/avsc-types")', resolveDir: fileURLToPath(new URL('..', import.meta.url)) },
    bundle: true, write: false, format: 'cjs', platform: 'node', target: 'es2022', minify: true,
    external: [...builtinModules, 'node:*'],
  });
  function record(value: number, index: number) {
    return {title:'café 😀 '+index+'x'.repeat(1500),ratio:value,measure:index===0?-1.25e200:value,
      bytes:Buffer.from([0,255,42]),values:[-42,0,2147483648],tags:{language:'日本語'},optional:index%2?'optional':null,
      detail:{valid:index%2===0,id:Buffer.from([1,2,3,4])}};
  }
  const values = [0,-0,Math.PI,NaN,Infinity,-Infinity];
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    const result = await createNodeCommand({ libraries: [{ avsc: async () => ({ source: outputFiles[0]!.text, names: ['Type'] }) }] }).execute({
      command: 'node', args: ['--input-type=module', '-e', `
        import {Type} from 'avsc';const fs=require('fs');
        const type=Type.forSchema(${JSON.stringify(schema)}),record=${record.toString()};
        const values=[0,-0,Math.PI,NaN,Infinity,-Infinity];
        for(let index=0;index<values.length;index++){
          const input=record(values[index],index),bytes=type.toBuffer(input),decoded=type.fromBuffer(bytes);
          if(decoded.title!==input.title||!Object.is(decoded.ratio,Math.fround(input.ratio))||!Object.is(decoded.measure,input.measure)||!decoded.bytes.equals(input.bytes))throw new Error('Avro roundtrip');
          fs.writeFileSync('/record-'+index+'.avro',bytes);
        }
        let rejected=false;try{type.fromBuffer(Buffer.alloc(0));}catch{rejected=true;}
        if(!rejected||type.isValid({...record(1,0),ratio:'invalid'}))throw new Error('invalid Avro data accepted');
        if(type.fromBuffer(type.toBuffer(record(1,0))).ratio!==1)throw new Error('Avro recovery failed');
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    const native = avro.Type.forSchema(schema);
    for (let index=0;index<values.length;index++) {
      const bytes = Buffer.from(await readFuseFile(fs, '/record-'+index+'.avro'));
      const expected = record(values[index]!,index);
      assert.deepEqual(bytes, native.toBuffer(expected));
      const restored = native.fromBuffer(bytes);
      assert.equal(restored.title, expected.title);
      assert.equal(restored.ratio, Math.fround(expected.ratio));
      assert.equal(restored.measure, expected.measure);
      assert.deepEqual(restored.bytes, expected.bytes);
      assert.deepEqual(restored.values, expected.values);
      assert.deepEqual(restored.tags, expected.tags);
      assert.equal(restored.optional, expected.optional);
      assert.equal(restored.detail.valid, expected.detail.valid);
      assert.deepEqual(restored.detail.id, expected.detail.id);
    }
  } finally { await fs.destroy(); }
});

test('Avro Node file APIs stream compressed containers across invocations', async () => {
  const schema: Schema = {type:'record',name:'Row',fields:[{name:'label',type:'string'},{name:'value',type:'double'}]};
  const { outputFiles } = await build({
    stdin: { contents: 'module.exports=require("avsc")', resolveDir: fileURLToPath(new URL('..', import.meta.url)) },
    bundle: true, write: false, format: 'cjs', platform: 'node', target: 'es2022', minify: true,
    external: [...builtinModules, 'node:*'],
  });
  const fs = createMemoryFuseFileSystem();
  const node = createNodeCommand({limits:{operations:10000},libraries:[{avsc:async()=>({source:outputFiles[0]!.text,names:[]})}]});
  async function execute(source: string) {
    let stdout = '', stderr = '';
    const result = await node.execute({
      command:'node',args:['--input-type=module','-e',source],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);
    return stdout;
  }
  try {
    await execute(`
      const avro=require('avsc'),encoder=avro.createFileEncoder('/rows.avro',${JSON.stringify(schema)},{codec:'deflate',blockSize:128});
      const completed=require('stream/promises').finished(encoder);
      for(let index=0;index<32;index++)encoder.write({label:'café 😀 '+index+'x'.repeat(200),value:index+0.125});
      encoder.end();await completed;
    `);
    const stdout = await execute(`
      const avro=require('avsc'),header=avro.extractFileHeader('/rows.avro',{size:4});
      if(header.meta['avro.codec']!=='deflate'||header.meta['avro.schema'].name!=='Row')throw new Error('Avro header');
      const records=[];for await(const record of avro.createFileDecoder('/rows.avro'))records.push(record);
      console.log(JSON.stringify(records));
    `);
    const expected = Array.from({length:32},(_,index)=>({label:'café 😀 '+index+'x'.repeat(200),value:index+0.125}));
    assert.deepEqual(JSON.parse(stdout),expected);
    const bytes = await readFuseFile(fs,'/rows.avro');
    const decoded = [];
    const stream = Readable.from((function*(){for(let offset=0;offset<bytes.length;offset+=7)yield bytes.subarray(offset,offset+7);})()).pipe(new avro.streams.BlockDecoder());
    for await(const record of stream)decoded.push({label:record.label,value:record.value});
    assert.deepEqual(decoded,expected);
  } finally {await fs.destroy();}
});
