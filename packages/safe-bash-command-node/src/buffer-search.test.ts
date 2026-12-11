// Frozen Node 22.22.0 oracle: the guest implements Node 22; newer hosts change edge cases.
import node22 from "./fixtures/buffer-search-node22.json" with { type: "json" };
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

function probe(full = true) {
  const rows=[];
  const methods=['indexOf','lastIndexOf','includes'] as const;
  const offsets=full?[undefined,-99,-3,-1,-0.5,0,1,2.7,99,Infinity,-Infinity,NaN,null,'utf8']:[undefined,-1,1,99];
  const values=full?['','ab','😀',0,256,NaN,Buffer.from([0,255]),Uint8Array.from([97,98]),Buffer.alloc(0)]:['',Buffer.from([0,255]),Uint8Array.from([97,98])];
  for(const input of [Buffer.alloc(0),Buffer.from('ab😀ab'),Buffer.from([0,255,0,255,97,98,0])]) {
    for(const value of values)for(const offset of offsets)for(const method of methods) {
      try {rows.push(Reflect.apply(input[method],input,[value,offset]));}catch(error){rows.push((error as Error).name);}
    }
  }
  const bytes=Buffer.from('ababa😀','utf16le');
  for(const encoding of full?['utf16le','UTF-16LE','ucs2','ucs-2','unknown','',null,42]:['utf16le']) {
    for(const value of ['a','ba','',Buffer.from('ba','utf16le'),Buffer.from([97,0,98]),Buffer.from([97]),Buffer.alloc(0),97]) {
      for(const offset of full?[undefined,-3,0,1,2,3,5,13,14,99]:[undefined,1,99])for(const method of methods) {
        try {rows.push(Reflect.apply(bytes[method],bytes,[value,offset,encoding]));}catch(error){rows.push((error as Error).name);}
      }
    }
  }
  for(const value of [null,undefined,{},[],true,1n,Symbol('needle'),new Uint16Array([97]),new DataView(new ArrayBuffer(2))]) {
    for(const method of methods) {
      try {rows.push(Reflect.apply(bytes[method],bytes,[value]));}catch(error){rows.push((error as Error).name);}
    }
  }
  for(const offset of [1n,2n**40n,Symbol('offset'),{},[],true]) {
    for(const method of methods) {
      try {rows.push(Reflect.apply(bytes[method],bytes,['a',offset]));}catch(error){rows.push((error as Error).name);}
    }
  }
  if(full)for(const input of [[97],[97,0],[97,0,98],[97,0,98,0,99]]) {
    const buffer=Buffer.from(input);
    for(const value of ['','a','b','x',Buffer.from([97]),Buffer.from([97,0]),Buffer.from([97,0,98]),Buffer.alloc(0)]) {
      for(const offset of [-5,-1,0,1,2,3,4,5,99])for(const method of methods)rows.push(Reflect.apply(buffer[method],buffer,[value,offset,'utf16le']));
    }
  }
  if(full) {
    for(const encoding of ['utf8','hex','base64','base64url','latin1','ascii']) {
      const input=Buffer.from('abcabc'),value=Buffer.from('bc').toString(encoding as BufferEncoding);
      for(const method of methods)rows.push(Reflect.apply(input[method],input,[value,undefined,encoding]));
    }
    for(const receiver of [null,undefined,{},'abc',[]])for(const method of methods) {
      try {rows.push(Reflect.apply(Buffer.prototype[method],receiver,['a']));}catch(error){rows.push((error as Error).name);}
    }
  }
  const shared=Buffer.from([99,1,2,1,2,99]).subarray(1,5);
  rows.push(shared.indexOf(Buffer.from([1,2])),shared.lastIndexOf(Buffer.from([1,2])));
  return rows;
}

for(const profile of ['quickjs','safejs'] as const)test('Buffer byte and string searches match Node in '+profile,async()=>{
  let command=createNodeCommand({limits:{operations:10000}});
  if(profile==='safejs') {
    const {Budget,run,declareHostOperation,makeFsModule}=await import('@poe-code/safe-js');
    const {createNodeCommand}=await import('./commands/node/index.js');
    command=createNodeCommand({runtime:{run,declareHostOperation,makeFsModule,createBudget:(options:ConstructorParameters<typeof Budget>[0])=>new Budget(options)}});
  }
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try {
    const result=await command.execute({
      command:'node',args:['-e',`console.log(JSON.stringify((${probe.toString()})(${profile === 'quickjs'})));`],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);
    const actual=JSON.parse(stdout),expected=node22[profile];assert.equal(actual.length,expected.length);
    for(let index=0;index<expected.length;index++)assert.deepEqual(actual[index],expected[index],'case '+index);
  } finally {await fs.destroy();}
});
