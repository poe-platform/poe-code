import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([1,2])('retains String iterator receiver conversion across %s-step checkpoints',async maxSteps=>{
 const source=`let log='';const input={get [Symbol.toPrimitive](){log+='g';return function(hint){log+=hint;return 'ab'}}};await 0;const iterator=String.prototype[Symbol.iterator].call(input);return [iterator.next().value,iterator.next().value,log]`,initial=run(source),expected={ok:true,returnValue:['a','b','gstring']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<140;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['boxed string in ListFormat',`const f=new Intl.ListFormat('en'),input=new String('ab');await 0;return f.format(input)`,'a and b'],
 ['ordinary conversion fallback',`let log='';const input={toString(){log+='s';return {}},valueOf(){log+='v';return 'ab'}};await 0;return [Array.from(String.prototype[Symbol.iterator].call(input)),log]`,[['a','b'],'sv']],
 ['replaced getter',`let calls=0;const input={get toString(){calls++;Object.defineProperty(this,'toString',{value(){throw 'repeated'}});return function(){calls++;return 'ab'}}};await 0;return [Array.from(String.prototype[Symbol.iterator].call(input)),calls]`,[['a','b'],2]],
 ['surrogate pairs',`const input={toString(){return 'a🌟\ud800'}};await 0;return Array.from(String.prototype[Symbol.iterator].call(input))`,['a','🌟','\ud800']],
 ['empty input',`await 0;const i=String.prototype[Symbol.iterator].call('');return [i.next().done,i.next().done]`,[true,true]],
 ['primitive receiver',`await 0;return Array.from(String.prototype[Symbol.iterator].call(42))`,['4','2']],
 ['symbol conversion error',`await 0;try{String.prototype[Symbol.iterator].call(Symbol('x'))}catch(e){return e.name}`,'TypeError'],
 ['abrupt identity',`const marker={};let calls=0;const input={toString(){calls++;throw marker},valueOf(){calls+=10;return 'b'}};await 0;try{String.prototype[Symbol.iterator].call(input)}catch(e){return [e===marker,calls]}`,[true,1]]
] as const)('retains String iterator %s',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<140;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:3})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('independently restores String iterator conversion',async()=>{
 const source=`let calls=0;const input={get toString(){calls++;return function(){calls++;return 'a'}}};await 0;return [String.prototype[Symbol.iterator].call(input).next().value,calls]`,expected={ok:true,returnValue:['a',2]},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  if(!Object.values(snapshot.heap as Record<string,any>).some(f=>f.kind==='reflection-frame'&&f.operation==='String.iterator'&&f.call!==undefined))continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No String iterator conversion checkpoint');
});
