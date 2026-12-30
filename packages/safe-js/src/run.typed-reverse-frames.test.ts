import {expect,it,vi} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['reverse','toReversed'])('advances TypedArray.%s with one-step budgets',async method=>{
  const source=`effect();return new Uint8Array([1,2,3,4]).${method}();`;
  const effect=vi.fn();let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<120;slice++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:new Uint8Array([4,3,2,1])});expect(effect).toHaveBeenCalledTimes(1);
});

it.each(['Float16Array','Float64Array','BigInt64Array'])('retains %s element bytes across reverse checkpoints',async name=>{
  const size=name==='Float16Array'?2:8;
  const source=`const a=new ${name}(bytes.buffer);a.reverse();return bytes;`;
  const input=Uint8Array.from({length:size*4},(_,i)=>i+1);
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,bindings:{bytes:input},budget:new Budget({maxSteps:3})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot?.execution).toBeDefined();
  }
  const bytes=Uint8Array.from({length:size*4},(_,i)=>(3-Math.floor(i/size))*size+i%size+1);
  expect(result).toMatchObject({ok:true,returnValue:bytes});
});

it.each(['reverse','toReversed'])('preserves %s buffer offsets and alias behavior',async method=>{
  const source=`const buffer=new ArrayBuffer(6);const bytes=new Uint8Array(buffer);bytes[0]=9;bytes[5]=8;const a=new Uint8Array(buffer,1,4);a[0]=1;a[1]=2;a[2]=3;a[3]=4;const b=a.${method}();return [bytes,b,a===b];`;
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<30;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:10})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  }
  expect(result).toMatchObject({ok:true,returnValue:[new Uint8Array(method==='reverse'?[9,4,3,2,1,8]:[9,1,2,3,4,8]),new Uint8Array([4,3,2,1]),method==='reverse']});
});
