import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
 ['includes', `[1,2,3].includes(3)`,true],
 ['indexOf', `[1,2,3].indexOf(3)`,2],
 ['lastIndexOf', `[1,2,3].lastIndexOf(1)`,0],
 ['at', `[1,2,3].at({valueOf(){calls++;return -1}})`,3]
] as const)('retains Array.%s progress at one-step checkpoints',async(_name,expression,value)=>{
 const source=`let calls=0;await 0;return [${expression},calls]`,initial=run(source),expected={ok:true,returnValue:[value,_name==='at'?1:0]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<110;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['ordered includes getters', `const a={get length(){log+='l';return 2},get 0(){log+='a';return 1},get 1(){log+='b';return 2}};return [Array.prototype.includes.call(a,2,{valueOf(){log+='s';return 0}}),log]`,[true,'lsab']],
 ['sparse indexOf', `const a={length:3,get 2(){log+='c';return 7}};return [Array.prototype.indexOf.call(a,7),log]`,[2,'c']],
 ['reverse getters', `const a={length:2,get 0(){log+='a';return 1},get 1(){log+='b';return 2}};return [Array.prototype.lastIndexOf.call(a,1),log]`,[0,'ba']],
 ['at conversion and getter', `const a={get length(){log+='l';return 1},get 0(){log+='a';return 4}};return [Array.prototype.at.call(a,{valueOf(){log+='s';return -1}}),log]`,[4,'lsa']],
 ['SameValueZero', `return [[NaN].includes(NaN),[NaN].indexOf(NaN),[NaN].lastIndexOf(NaN),[,].includes(undefined)]`,[true,-1,-1,true]],
 ['abrupt getter identity', `const reason={};try{Array.prototype.includes.call({length:1,get 0(){log+='a';throw reason}},1)}catch(e){return [e===reason,log]}`,[true,'a']],
 ['proxy has and get', `const a=new Proxy({length:2,1:4},{get(t,k){log+='g'+k;return t[k]},has(t,k){log+='h'+k;return k in t}});return [Array.prototype.indexOf.call(a,4),log]`,[1,'glengthh0h1g1']]
] as const)('retains Array lookup %s across slices',async(_name,body,returnValue)=>{
 const source=`let log='';await 0;${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<190;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('independently restores a lookup after its first getter',async()=>{
 const source=`let log='';await 0;const a={length:2,get 0(){log+='a';return 1},get 1(){log+='b';return 2}};return [Array.prototype.includes.call(a,2),log]`;
 const initial=run(source),expected={ok:true,returnValue:[true,'ab']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='Array.includes'&&heap[f.state.id].entries.index===1);
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No array scan checkpoint');
});
