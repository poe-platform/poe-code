import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source: string, options?: NodeCommandsOptions) {
  const fs = createMemoryFuseFileSystem();let stdout='',stderr='';
  try {
    const result=await createNodeCommand(options).execute({
      command:'node',args:['-e',source],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    return {...result,stdout,stderr};
  } finally {await fs.destroy();}
}

test('deprecate preserves receiver, results, errors, constructor identity and function length', async () => {
  const result=await run(`
    const {deprecate}=require('util');process.noDeprecation=true;
    const add=deprecate(function(a,b){return this.base+a+b;},'old');console.log(add.call({base:1},2,3),add.length);
    class Value{static marker=42;constructor(value){this.value=value;this.target=new.target;}}
    const Wrapped=deprecate(Value,'old'),value=new Wrapped(7);
    console.log(value instanceof Value,value instanceof Wrapped,new Value(8) instanceof Wrapped,value.target===Wrapped,Wrapped.marker,value.value);
    class Child extends Wrapped{};const child=new Child(9);console.log(child instanceof Child,child.target===Child,child.value);
    const reason=new Error('original');try{deprecate(()=>{throw reason;},'old')();}catch(error){console.log(error===reason);}
    deprecate(async()=>42,'old')().then(value=>console.log(value));
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'6 2\ntrue true true true 42 7\ntrue true 9\ntrue\n42\n');
  assert.equal(result.stderr,'');
});

test('deprecations warn once per wrapper or code and reset between invocations', async () => {
  const source=`
    const {deprecate}=require('util');
    const first=deprecate(()=>1,'use new API','DEP_DEMO'),second=deprecate(()=>2,'duplicate code','DEP_DEMO');
    first();first();second();
    const uncoded=deprecate(()=>3,'uncoded');uncoded();uncoded();
    deprecate(()=>4,'separate wrapper')();console.log('entry finished');
  `;
  for(let index=0;index<2;index++){
    const result=await run(source);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'entry finished\n');
    assert.equal(result.stderr,'(node:1) [DEP_DEMO] DeprecationWarning: use new API\n(node:1) DeprecationWarning: uncoded\n(node:1) DeprecationWarning: separate wrapper\n');
  }
});

test('deprecation suppression can defer the first warning or suppress queued diagnostics', async () => {
  const result=await run(`
    const {deprecate}=require('util');const call=deprecate(()=>42,'deferred');
    process.noDeprecation=true;console.log(call());process.noDeprecation=false;console.log(call());
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'42\n42\n');
  assert.equal(result.stderr,'(node:1) DeprecationWarning: deferred\n');
  const suppressed=await run(`require('util').deprecate(()=>{},'queued')();process.noDeprecation=true;`);
  assert.equal(suppressed.exitCode,0,suppressed.stderr);
  assert.equal(suppressed.stderr,'');
});

test('throwDeprecation fails on the next tick and warning output obeys the fatal byte limit', async () => {
  const thrown=await run(`process.throwDeprecation=true;require('util').deprecate(()=>console.log('function ran'),'stop old API','DEP_STOP')();console.log('entry finished');`);
  assert.equal(thrown.exitCode,1);
  assert.equal(thrown.stdout,'function ran\nentry finished\n');
  assert.match(thrown.stderr,/stop old API/);
  const limited=await run(`require('util').deprecate(()=>{},'x'.repeat(200))();`,{limits:{outputBytes:64}});
  assert.equal(limited.exitCode,1);
  assert.match(limited.stderr,/output limit exceeded/);
});
