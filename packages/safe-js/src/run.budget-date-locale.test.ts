import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
 ['invalid Date skips options',`let calls=0;const d=new Date(NaN);return [d.toLocaleString({get length(){calls++;throw 7}},null),calls];`,['Invalid Date',0]],
 ['locale conversion preserves original time',`let calls=0;const d=new Date(0);const locales=[{toString(){calls++;d.setTime(31536000000);return 'en-US'}}];return [d.toLocaleDateString(locales,{year:'numeric',timeZone:'UTC'}),calls,d.getTime()];`,['1970',1,31536000000]],
 ['option conversion and order',`let log='';const opts={get timeZone(){log+='z';return 'UTC'},get year(){log+='y';return {toString(){log+='s';return 'numeric'}}}};return [new Date(0).toLocaleString('en-US',opts),log];`,['1970','zys']],
 ['fractional number conversion',`let calls=0;const result=new Date(123).toLocaleTimeString('en-US',{timeZone:'UTC',fractionalSecondDigits:{valueOf(){calls++;return 2.8}}});return [result,calls];`,['12',1]],
 ['abrupt option conversion',`const reason={};let calls=0;try{new Date(0).toLocaleString('en',{calendar:{toString(){calls++;throw reason}},get year(){calls+=10}})}catch(e){return [e===reason,calls]}`,[true,1]],
 ['invalid zone stops option reads',`let calls=0;try{new Date(0).toLocaleString('en',{timeZone:'bad/zone',get year(){calls++}})}catch(e){return [e.name,calls]}`,['RangeError',0]],
 ['style validation',`try{return new Date(0).toLocaleDateString('en',{timeStyle:'short',timeZone:'UTC'})}catch(e){return e.name}`,'TypeError'],
 ['bound callback',`return await Promise.resolve('en-US').then(new Date(0).toLocaleDateString.bind(new Date(0),'en-US',{year:'numeric',timeZone:'UTC'}));`,'1970'],
 ['primitive options',`Number.prototype.year='numeric';Number.prototype.timeZone='UTC';return new Date(0).toLocaleString('en-US',7);`,'1970'],
 ['date',`return new Date(0).toLocaleDateString('en-US',{year:'numeric',timeZone:'UTC'});`,'1970'],
 ['time',`return new Date(0).toLocaleTimeString('en-US',{hour:'numeric',hourCycle:'h23',timeZone:'UTC'});`,'00'],
 ['combined',`return new Date(0).toLocaleString('en-US',{year:'numeric',timeZone:'UTC'});`,'1970']
] as const)('retains Date locale %s across one-step checkpoints',async(_name,source,returnValue)=>{
 expect(await run(source)).toMatchObject({ok:true,returnValue});
 let snapshot:RunSnapshot|undefined,result;
 for(let slice=0;slice<200;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject({ok:true,returnValue});
});

it('restores option character charging independently and rejects incomplete progress',async()=>{
 const source=`let calls=0;const options={get year(){calls++;return {toString(){calls++;return 'numeric'}}},timeZone:'UTC'};return [new Date(0).toLocaleDateString('en-US',options),calls];`;
 let snapshot:RunSnapshot|undefined;
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot!.heap as Record<string,any>;
  const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Date.toLocaleDateString'&&heap[node.state.id].entries.phase==='options');
  if(frame===undefined)continue;
  const state=heap[frame.state.id].entries;
  const options=heap[state.options.id].entries;
  if(options.phase!=='convert'||options.index!==8||options.option===undefined)continue;
  const option=heap[options.option.id].entries;
  if(option.text!=='numeric')continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:['1970',2]});
  for(const change of ['phase','index','text','conversion','time'] as const){
   const invalid=JSON.parse(JSON.stringify(snapshot));
   const progress=invalid.heap[state.options.id].entries;
   if(change==='phase')progress.phase='invalid';
   if(change==='index')progress.index=100;
   if(change==='text')invalid.heap[options.option.id].entries.cursor=100;
   if(change==='conversion')delete invalid.heap[options.option.id].entries.text;
   if(change==='time')delete invalid.heap[frame.state.id].entries.time;
   await expect(run(source,{snapshot:invalid})).rejects.toThrow();
  }
  return;
 }
 throw new Error('No Date locale option checkpoint');
});
