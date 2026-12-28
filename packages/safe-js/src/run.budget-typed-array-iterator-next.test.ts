import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([['Uint8Array','42'],['Uint8Array','{}'],['BigInt64Array','null'],['Float16Array','undefined']])('preserves %s constructor failure for iterator next %s across checkpoints',async(constructor,next)=>{
  const source=`let calls=0;try{new ${constructor}({[Symbol.iterator](){calls++;return {next:${next}}}})}catch(e){return [calls,e.name]}`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:[1,'TypeError']});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[1,'TypeError']});
});
