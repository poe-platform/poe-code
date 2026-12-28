import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['Map','Set'])('retains %s iterator next across one-step checkpoints',async kind=>{
 const source=`const items=${kind==='Map'?"new Map([['a',1],['b',2]])":"new Set(['a','b'])"},iterator=items.keys();await 0;return [iterator.next(),iterator.next(),iterator.next()]`,expected={ok:true,returnValue:[{value:'a',done:false},{value:'b',done:false},{value:undefined,done:true}]},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([1,2])('retains collection iterator calls nested in ListFormat with %s-step budgets',async maxSteps=>{
 const source=`const f=new Intl.ListFormat('en'),items=new Set(['a','b']);await 0;return f.format(items.values())`,initial=run(source),expected={ok:true,returnValue:'a and b'};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('retains Map iterator calls nested in Object.fromEntries',async()=>{
 const source=`const items=new Map([['a',1],['b',2]]);await 0;return Object.fromEntries(items.entries())`,initial=run(source),expected={ok:true,returnValue:{a:1,b:2}};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['Map','Set'])('retains %s iterator mutations and exhaustion',async kind=>{
 const source=`const items=${kind==='Map'?"new Map([['a',1],['b',2]])":"new Set(['a','b'])"},iterator=items.keys(),first=iterator.next();await 0;items.delete('a');items.delete('b');${kind==='Map'?"items.set('c',3);items.set('a',4)":"items.add('c');items.add('a')"};const second=iterator.next(),third=iterator.next(),end=iterator.next();${kind==='Map'?"items.set('d',5)":"items.add('d')"};return [first,second,third,end,iterator.next()]`,expected={ok:true,returnValue:[{value:'a',done:false},{value:'c',done:false},{value:'a',done:false},{value:undefined,done:true},{value:undefined,done:true}]},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<140;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['Map','Set'])('retains %s entry arrays in for-of loops',async kind=>{
 const source=`const items=${kind==='Map'?"new Map([['a',1],['b',2]])":"new Set(['a','b'])"},out=[];await 0;for(const entry of items.entries()){out.push([Object.getPrototypeOf(entry)===Array.prototype,entry])}return out`,expected={ok:true,returnValue:[[true,['a',kind==='Map'?1:'a']],[true,['b',kind==='Map'?2:'b']]]},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<140;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['Map','Set'])('independently restores a nested %s iterator step',async kind=>{
 const source=`const f=new Intl.ListFormat('en'),items=${kind==='Map'?"new Map([['a',1],['b',2]])":"new Set(['a','b'])"};await 0;return f.format(items.keys())`,expected={ok:true,returnValue:'a and b'},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  if(!Object.values(snapshot.heap as Record<string,any>).some(f=>f.kind==='reflection-frame'&&f.operation===`${kind}Iterator.next`))continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error(`No ${kind} iterator checkpoint`);
});
