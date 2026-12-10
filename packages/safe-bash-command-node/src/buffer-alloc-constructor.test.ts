import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

function probe(){
  const rows=[];
  for(const name of ['alloc','allocUnsafe','allocUnsafeSlow'] as const){
    for(const size of [0,1,4,7.9]){
      const Allocate=Buffer[name];const buffer=new (Allocate as unknown as new(size:number)=>Buffer)(size);
      rows.push([name,size,buffer.length,Buffer.isBuffer(buffer),buffer instanceof Uint8Array]);
      buffer.fill(0x5a);rows.push(buffer.toString('hex'));
    }
    for(const value of [undefined,null,'4',-1,Infinity,NaN]){
      try{Reflect.construct(Buffer[name],[value]);rows.push('invalid accepted');}catch(error){rows.push((error as Error).name);}
    }
  }
  const bytes=Reflect.construct(Buffer.alloc,[5,'café']);rows.push(bytes.toString('hex'));
  return rows;
}
for(const profile of ['quickjs','safejs'])test(`Buffer allocators support constructor calls used by CBOR-X in ${profile}`,async()=>{
  let command=createNodeCommand();
  if(profile==='safejs'){
    const {Budget,run,declareHostOperation,makeFsModule}=await import('@poe-code/safe-js');
    const {createNodeCommand}=await import('./commands/node/index.js');
    command=createNodeCommand({runtime:{run,declareHostOperation,makeFsModule,createBudget:(options:ConstructorParameters<typeof Budget>[0])=>new Budget(options)}});
  }
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try{
    const result=await command.execute({
      command:'node',args:['-e',`console.log(JSON.stringify((${probe.toString()})()));`],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);assert.deepEqual(JSON.parse(stdout),probe());
  }finally{await fs.destroy();}
});
