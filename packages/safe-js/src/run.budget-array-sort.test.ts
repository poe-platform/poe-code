import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['sort','toSorted'] as const)('retains Array.%s progress across one-step checkpoints',async(method)=>{
 const source=`const a=[3,2,1];await 0;return [a.${method}(),a]`,initial=run(source),expected={ok:true,returnValue:[[1,2,3],method==='sort'?[1,2,3]:[3,2,1]]};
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
 ['callback conversion',`const a=[2,1];let calls=0;const result=a.sort((a,b)=>{calls++;return {valueOf(){calls++;return a-b}}});return [result,calls];`,[[1,2],2]],
 ['stable order',`return [{k:1,id:'a'},{k:1,id:'b'},{k:0,id:'c'}].toSorted((a,b)=>a.k-b.k).map(x=>x.id)`,['c','a','b']],
 ['sparse in-place sort',`const a=[,2,undefined,1];a.sort();return [a[0],a[1],a[2],2 in a,3 in a,a.length]`,[1,2,undefined,true,false,4]],
 ['sparse copy sort',`const a=[,2,undefined,1],b=a.toSorted();return [b[0],b[1],b[2],2 in b,3 in b,0 in a]`,[1,2,undefined,true,true,false]],
 ['getters and setters',`let log='';const a={length:2,get 0(){log+='a';return 2},set 0(v){log+='c'+v},get 1(){log+='b';return 1},set 1(v){log+='d'+v}};Array.prototype.sort.call(a);return log`, 'abc1d2'],
 ['throwing comparator',`let calls=0;const reason={};try{[2,1].sort(()=>{calls++;throw reason})}catch(e){return [e===reason,calls]}`,[true,1]],
 ['frozen copy receiver',`return Object.freeze([2,1]).toSorted()`,[1,2]],
 ['default string hooks',`let log='';const a={toString(){log+='a';return 'a'}},b={toString(){log+='b';return 'b'}};const result=[b,a].sort();return [result[0]===a,result[1]===b,log]`,[true,true,'ba']]
] as const)('retains Array sorting %s across checkpoints',async(_name,body,returnValue)=>{
 const source=`await 0;${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('independently restores midway through moving an insertion suffix',async()=>{
 const source=`const a=[3,2,1];await 0;return a.sort()`,initial=run(source),expected={ok:true,returnValue:[1,2,3]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>{
   if(f.kind!=='reflection-frame'||f.operation!=='Array.sort')return false;
   const state=heap[f.state.id].entries;return state.phase==='move'&&state.index===2&&state.cursor===0;
  });
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No partial sort move checkpoint');
});


it.each([
 ['trapped sparse object', `let deletes='';const a=new Proxy({0:2,1:1,length:3},{deleteProperty(t,k){deletes+=k;return Reflect.deleteProperty(t,k)}});Array.prototype.sort.call(a);return [a[0],a[1],2 in a,deletes]`, [1,2,false,'2']],
 ['forwarded sparse array', `const a=new Proxy([,2,undefined,1],{});a.sort();return [a[0],a[1],a[2],2 in a,3 in a]`, [1,2,undefined,true,false]]
] as const)('retains sort deletion progress for %s at one step',async(_name,body,returnValue)=>{
 const source=`await 0;${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<180;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
