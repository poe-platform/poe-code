import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([1,2])('retains ordinary constructor prototype lookup across %s-step checkpoints',async maxSteps=>{
 const source=`let log='';function F(v){log+='b';this.value=v}function G(){}const p=new Proxy(G,{get(t,k){log+=k;return Reflect.get(t,k)}});await 0;const v=Reflect.construct(F,[7],p);return [v.value,Object.getPrototypeOf(v)===G.prototype,log]`,initial=run(source),expected={ok:true,returnValue:[7,true,'prototypeb']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<180;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['primitive prototype fallback',`let calls=0;function F(v){this.value=v}const P=new Proxy(function(){},{get(t,k){calls++;return 1}});await 0;const v=Reflect.construct(F,[7],P);return [v.value,Object.getPrototypeOf(v)===Object.prototype,calls]`,[7,true,1]],
 ['abrupt prototype lookup',`let calls=0;const marker={};function F(){calls+=10}const P=new Proxy(function(){},{get(){calls++;throw marker}});await 0;try{Reflect.construct(F,[],P)}catch(e){return [e===marker,calls]}`,[true,1]],
 ['selected prototype identity',`let calls=0;const proto={};function F(){calls+=10}const P=new Proxy(function(){},{get(){calls++;return proto}});await 0;const v=Reflect.construct(F,[],P);return [Object.getPrototypeOf(v)===proto,calls]`,[true,11]],
 ['object return override',`let calls=0;const result={};function F(){calls+=10;return result}const P=new Proxy(function(){},{get(t,k){calls++;return Reflect.get(t,k)}});await 0;return [Reflect.construct(F,[],P)===result,calls]`,[true,11]],
 ['primitive return receiver',`let calls=0;function F(){calls+=10;this.value=7;return 1}const P=new Proxy(function(){},{get(t,k){calls++;return Reflect.get(t,k)}});await 0;const v=Reflect.construct(F,[],P);return [v.value,calls]`,[7,11]],
 ['newTarget in parameters',`let calls=0;function F(v=new.target){calls++;this.target=v}const P=new Proxy(function(){},{get(t,k){calls++;return Reflect.get(t,k)}});await 0;const v=Reflect.construct(F,[],P);return [v.target===P,calls]`,[true,2]]
] as const)('retains constructor %s',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<180;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('independently restores a constructor prototype trap',async()=>{
 const source=`let log='';function F(v){log+='b';this.value=v}function G(){}const p=new Proxy(G,{get(t,k){log+='p';return Reflect.get(t,k)}});await 0;const v=Reflect.construct(F,[7],p);return [v.value,Object.getPrototypeOf(v)===G.prototype,log]`,expected={ok:true,returnValue:[7,true,'pb']},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  if(!Object.values(snapshot.heap as Record<string,any>).some(f=>f.kind==='reflection-frame'&&f.operation==='Function.construct'&&f.call!==undefined))continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No constructor prototype checkpoint');
});
