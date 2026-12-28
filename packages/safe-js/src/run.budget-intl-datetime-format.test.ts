import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['format','formatToParts','formatRange','formatRangeToParts'])('retains %s input conversion across checkpoints',async(method)=>{
 const range=method.includes('Range'),parts=method.includes('Parts');
 const source=`let calls=0;const f=new Intl.DateTimeFormat('en-US',{year:'numeric',timeZone:'UTC'});await 0;const value={valueOf(){calls++;return 0}};const result=f.${method}(value${range?',value':''});return [${parts?'result[0].value':'result'},calls];`;
 const expected={ok:true,returnValue:['1970',range?2:1]};
 const initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<180;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['range coercion order',`let log='';const end={valueOf(){log+='x';return 0}};const start={valueOf(){log+='a';end.valueOf=()=>{log+='b';return 0};return 0}};return [f.formatRange(start,end),log];`,['1970','ab']],
 ['abrupt first input',`const reason={};let calls=0;try{f.formatRange({valueOf(){calls++;throw reason}},{valueOf(){calls+=10;return 0}})}catch(e){return [e===reason,calls]}`,[true,1]],
 ['abrupt second input',`const reason={};let calls=0;try{f.formatRange({valueOf(){calls++;return 0}},{valueOf(){calls++;throw reason}})}catch(e){return [e===reason,calls]}`,[true,2]],
 ['missing range input',`let calls=0;try{f.formatRange({valueOf(){calls++;return 0}})}catch(e){return [e.name,calls]}`,['TypeError',0]],
 ['detached bound format',`const format=f.format;let calls=0;return [format.call(null,{valueOf(){calls++;return 0}}),calls];`,['1970',1]],
 ['promise callback',`let calls=0;const result=await Promise.resolve({valueOf(){calls++;return 0}}).then(f.format);return [result,calls];`,['1970',1]]
] as const)('preserves DateTimeFormat %s across one-step restores',async(_name,body,returnValue)=>{
 const source=`const f=new Intl.DateTimeFormat('en-US',{year:'numeric',timeZone:'UTC'});await 0;${body}`;
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['format','formatToParts'])('reads the clock once for %s across slices',async(method)=>{
 let calls=0;const clock={now:()=>{calls++;return 0},snapshot:()=>undefined};
 const source=`const f=new Intl.DateTimeFormat('en-US',{year:'numeric',timeZone:'UTC'});await 0;const result=f.${method}();return ${method==='format'?'result':'result[0].value'};`;
 const initial=run(source,{clock});
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject({ok:true,returnValue:'1970'});
 for(let slice=0;slice<80;slice++){
  const task=run(source,{snapshot,clock,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject({ok:true,returnValue:'1970'});
 expect(calls).toBe(2);
});

it('restores the second range conversion without repeating the first',async()=>{
 const source=`const f=new Intl.DateTimeFormat('en-US',{year:'numeric',timeZone:'UTC'});let log='';await 0;const result=f.formatRange({valueOf(){log+='a';return 0}},{valueOf(){log+='b';return 0}});return [result,log];`;
 const initial=run(source);let snapshot:RunSnapshot=JSON.parse(await dump(initial));
 expect(await initial).toMatchObject({ok:true,returnValue:['1970','ab']});
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot!.heap as Record<string,any>;
  const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Intl.DateTimeFormat.formatRange'&&heap[node.state.id].entries.index===1);
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:['1970','ab']});
  heap[frame.state.id].entries.index=99;
  await expect(run(source,{snapshot})).rejects.toThrow('Invalid DateTimeFormat input position');
  return;
 }
 throw new Error('No second DateTimeFormat input checkpoint');
});
