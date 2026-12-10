import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

function probe() {
  const rows=[];
  for(const chunks of [[],[[],[]],[[],[1,2,3]],[[1],[],[2,3]],[[1,2,3],[]],[[],[1],[],[2],[]]]) {
    for(const length of [undefined,0,1,3,6]) {
      const inputs=chunks.map((chunk,index)=>index%2?Uint8Array.from(chunk):Buffer.from(chunk));
      const output=Buffer.concat(inputs,length);
      for(const input of inputs)input.fill(255);
      rows.push({chunks,length:length??null,hex:output.toString('hex'),buffer:Buffer.isBuffer(output)});
    }
  }
  for(const length of [1.5,-1,'3',null,1n,Symbol('length')]) {
    const output=Reflect.apply(Buffer.concat,Buffer,[[],length]);
    rows.push({chunks:[],length:String(length),hex:output.toString('hex'),buffer:Buffer.isBuffer(output)});
  }
  return rows;
}

for(const profile of ['quickjs','safejs'])test('Buffer.concat preserves chunks after empty entries in '+profile,async()=>{
  let command=createNodeCommand();
  if(profile==='safejs') {
    const {Budget,run,declareHostOperation,makeFsModule}=await import('@poe-code/safe-js');
    const {createNodeCommand}=await import('./commands/node/index.js');
    command=createNodeCommand({runtime:{run,declareHostOperation,makeFsModule,createBudget:(options:ConstructorParameters<typeof Budget>[0])=>new Budget(options)}});
  }
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try {
    const result=await command.execute({
      command:'node',args:['-e',`console.log(JSON.stringify((${probe.toString()})()));`],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);
    assert.deepEqual(JSON.parse(stdout),probe());
  } finally {await fs.destroy();}
});
