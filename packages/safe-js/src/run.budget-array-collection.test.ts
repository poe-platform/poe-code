import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
 ['concat',`[1].concat([2,3])`,[1,2,3]],
 ['slice',`[1,2,3].slice(1)`,[2,3]],
 ['flat',`[1,[2,[3]]].flat(2)`,[1,2,3]]
] as const)('retains Array.%s collection progress across one-step checkpoints',async(_name,expression,returnValue)=>{
 const source=`await 0;return ${expression}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<130;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['concat holes',`const b=[1,,].concat([,3]);return [b.length,0 in b,1 in b,2 in b,b[3]]`,[4,true,false,false,3]],
 ['slice holes',`const b=[,2].slice();return [b[1],0 in b]`,[2,false]],
 ['flat holes',`return [,[1,,2]].flat()`,[1,2]],
 ['concat spreadable getters',`let calls=0;const b=[1].concat({[Symbol.isConcatSpreadable]:true,get length(){calls++;return 1},get 0(){calls++;return 2}});return [b,calls]`,[[1,2],2]],
 ['slice argument conversions',`let calls=0;const b=[1,2].slice({valueOf(){calls++;return 0}},{valueOf(){calls++;return 1}});return [b,calls]`,[[1],2]],
 ['flat depth conversion',`let calls=0;const b=[[[1]]].flat({valueOf(){calls++;return 2}});return [b,calls]`,[[1],1]],
 ['nested flat getter',`let calls=0;const a=[];Object.defineProperty(a,0,{get(){calls++;return [1]}});return [a.flat(2),calls]`,[[1],1]],
 ['abrupt slice getter',`const reason={};let calls=0;try{Array.prototype.slice.call({length:1,get 0(){calls++;throw reason}})}catch(e){return [e===reason,calls]}`,[true,1]]
] as const)('retains array collection %s across slices',async(_name,body,returnValue)=>{
 const source=`await 0;${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<150;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['concat','slice','flat'] as const)('reads Array.%s species once across checkpoints',async(method)=>{
 const source=`let calls=0;class A extends Array{static get [Symbol.species](){calls++;return Array}}const a=new A(1,2);await 0;const b=a.${method}();return [b,calls,Object.getPrototypeOf(b)===Array.prototype]`,initial=run(source),expected={ok:true,returnValue:[[1,2],1,true]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<130;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
