import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
 ['reverse',`return [a.reverse(),a]`,[[3,2,1],[3,2,1]]],
 ['pop',`return [a.pop(),a]`,[3,[1,2]]],
 ['shift',`return [a.shift(),a]`,[1,[2,3]]],
 ['unshift',`return [a.unshift(0),a]`,[4,[0,1,2,3]]],
 ['splice',`return [a.splice(1,1,4,5),a]`,[[2],[1,4,5,3]]]
] as const)('retains Array.%s progress across one-step checkpoints',async(_name,body,returnValue)=>{
 const source=`const a=[1,2,3];await 0;${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['reverse',`[,2]`,`a.reverse();return [a[0],a[1],0 in a,1 in a,log]`,[2,undefined,true,false,'1']],
 ['pop',`[1]`,`const r=a.pop();return [r,a.length,log]`,[1,0,'0']],
 ['shift',`[1,,]`,`const r=a.shift();return [r,0 in a,a.length,log]`,[1,false,1,'01']],
 ['unshift',`[,]`,`const r=a.unshift(1);return [r,a[0],1 in a,log]`,[2,1,false,'1']],
 ['splice',`[1,,]`,`const r=a.splice(0,1);return [r[0],0 in a,a.length,log]`,[1,false,1,'01']]
] as const)('retains sparse Proxy Array.%s deletions across slices',async(_name,input,body,returnValue)=>{
 const source=`let log='';const a=new Proxy(${input},{deleteProperty(t,k){log+=k;return Reflect.deleteProperty(t,k)}});await 0;${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<220;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['length conversion',`let calls=0;const a={length:{valueOf(){calls++;return 2}},0:1,1:2};Array.prototype.reverse.call(a);return [a[0],a[1],calls]`,[2,1,1]],
 ['failed final length',`let calls=0;const target=[1];const a=new Proxy(target,{set(){calls++;return false}});try{a.pop()}catch(e){return [e.name,target.length,0 in target,calls]}`,['TypeError',1,false,1]],
 ['splice conversions',`let calls=0;const a=[1,2,3];const r=a.splice({valueOf(){calls++;return 1}},{valueOf(){calls++;return 1}},4);return [r,a,calls]`,[[2],[1,4,3],2]],
 ['reverse pairs',`return [1,2,3,4].reverse()`,[4,3,2,1]]
] as const)('retains array mutation %s across slices',async(_name,body,returnValue)=>{
 const source=`await 0;${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
