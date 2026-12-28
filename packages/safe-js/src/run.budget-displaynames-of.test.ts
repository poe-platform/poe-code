import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
 ['input conversion',`return [names.of({toString(){calls++;return 'USD'}}),calls]`,['US Dollar',1]],
 ['character budget',`return names.of('USD')`,'US Dollar']
] as const)('retains DisplayNames.of %s across one-step checkpoints',async(_name,body,returnValue)=>{
 const source=`const names=new Intl.DisplayNames('en',{type:'currency'});let calls=0;await 0;${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['exotic conversion',`return [names.of({[Symbol.toPrimitive](hint){calls++;return hint==='string'?'USD':'EUR'}}),calls]`,['US Dollar',1]],
 ['fallback conversion',`return [names.of({toString(){calls++;return {}},valueOf(){calls++;return 'USD'}}),calls]`,['US Dollar',2]],
 ['abrupt conversion',`const reason={};try{names.of({toString(){calls++;throw reason}})}catch(e){return [e===reason,calls]}`,[true,1]],
 ['brand before conversion',`try{names.of.call({}, {toString(){calls++;return 'USD'}})}catch(e){return [e.name,calls]}`,['TypeError',0]],
 ['symbol rejection',`try{names.of(Symbol())}catch(e){return e.name}`,'TypeError'],
 ['invalid code',`try{names.of({toString(){calls++;return 'U'}})}catch(e){return [e.name,calls]}`,['RangeError',1]],
 ['missing display name',`return names.of('ZZZ')`,undefined],
 ['bound promise callback',`return await Promise.resolve('USD').then(names.of.bind(names))`,'US Dollar'],
 ['nested input conversion',`return [names.of({toString(){calls++;return names.of('USD')==='US Dollar'?'EUR':'USD'}}),calls]`,['Euro',1]]
] as const)('retains DisplayNames.of %s across slices',async(_name,body,returnValue)=>{
 const source=`const names=new Intl.DisplayNames('en',{type:'currency',fallback:'none'});let calls=0;await 0;${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<130;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('independently restores saved DisplayNames input without repeating conversion',async()=>{
 const source=`const names=new Intl.DisplayNames('en',{type:'currency'});let calls=0;await 0;return [names.of({toString(){calls++;return 'USD'}}),calls]`,initial=run(source),expected={ok:true,returnValue:['US Dollar',1]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='Intl.DisplayNames.of'&&heap[f.state.id].entries.code==='USD');
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  heap[frame.state.id].entries.index=4;await expect(run(source,{snapshot})).rejects.toThrow('Invalid DisplayNames cursor');return;
 }
 throw new Error('No DisplayNames input checkpoint');
});
