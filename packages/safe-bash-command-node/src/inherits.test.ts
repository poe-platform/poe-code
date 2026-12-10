import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

async function run(source:string){
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try{
    const result=await createNodeCommand().execute({
      command:'node',args:['--input-type=module','-e',source],fs,cwd:'/',env:{},signal:new AbortController().signal,
      stdin:toByteSource(''),stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},
      stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    return {...result,stdout,stderr};
  }finally{await fs.destroy();}
}

test('util.inherits preserves the child prototype and establishes instance inheritance',async()=>{
  const result=await run(`
    import {inherits} from 'node:util';
    function Parent(value){this.value=value;}Parent.prototype.read=function(){return this.value;};Parent.staticValue=42;
    function Child(value){Child.super_.call(this,value);}Child.prototype.child=function(){return 'child';};
    const original=Child.prototype;
    console.log(inherits(Child,Parent)===undefined,Child.prototype===original);
    const child=new Child('hello');console.log(child instanceof Parent,child instanceof Child,child.constructor===Child,child.read(),child.child());
    const descriptor=Object.getOwnPropertyDescriptor(Child,'super_');console.log(descriptor.value===Parent,descriptor.enumerable,descriptor.writable,descriptor.configurable,Child.staticValue===undefined);
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'true true\ntrue true true hello child\ntrue false true true true\n');
});

test('util.inherits supports npm-style function subclasses of Node streams',async()=>{
  const result=await run(`
    const {Transform,Readable,Writable}=require('stream'),{inherits}=require('util');
    function Upper(){Transform.call(this);}
    inherits(Upper,Transform);
    Upper.prototype._transform=function(chunk,encoding,callback){callback(null,chunk.toString().toUpperCase());};
    let output='';await require('stream/promises').pipeline(Readable.from(['café',' 😀']),new Upper(),new Writable({write(chunk,encoding,callback){output+=chunk;callback();}}));
    console.log(output);
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'CAFÉ 😀\n');
});

test('invalid inheritance inputs fail before changing an existing child prototype',async()=>{
  const result=await run(`
    const {inherits}=require('util');function Child(){}const parent=Object.getPrototypeOf(Child.prototype);
    for(const args of [[null,Child],[Child,null],[Child,()=>{}]]){
      try{inherits(...args);throw new Error('invalid inheritance accepted');}catch(error){if(error.code!=='ERR_INVALID_ARG_TYPE')throw error;}
    }
    console.log(Object.getPrototypeOf(Child.prototype)===parent,!Object.hasOwn(Child,'super_'));
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'true true\n');
});
