import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['Object','Reflect'])("preserves %s.defineProperty key conversion through checkpoints",async(api)=>{
  const source=`let calls=0;const out={};${api}.defineProperty(out,{toString(){calls++;return 'x'}},{value:7});return [calls,out.x];`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:[1,7]});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[1,7]});
});

it.each([
  ['typed target',`let calls=0;const out=new Uint8Array(1);Object.defineProperty(out,{toString(){calls++;return '0'}},{value:7});return [calls,out[0]];`,[1,7]],
  ['symbol hook',`let log='';const key=Symbol();const out={};Object.defineProperty(out,{get [Symbol.toPrimitive](){log+='g';return hint=>{log+=hint;return key}}},{value:7});return [log,out[key]];`,['gstring',7]],
  ['ordinary fallback',`let log='';const out={};Object.defineProperty(out,{toString(){log+='t';return {}},valueOf(){log+='v';return 'x'}},{value:7});return [log,out.x];`,['tv',7]],
  ['abrupt key conversion',`let calls=0;const reason={};try{Object.defineProperty({}, {toString(){calls++;throw reason}}, {value:7})}catch(e){return [calls,e===reason]}`,[1,true]]
] as const)('preserves property-key %s across checkpoints',async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<150;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});
