import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([1,2])('retains Proxy Function.bind metadata work across %s-step checkpoints',async maxSteps=>{
 const source=`let log='';function f(a,b){return this.base+a+b}const p=new Proxy(f,{getPrototypeOf(t){log+='p';return Reflect.getPrototypeOf(t)},getOwnPropertyDescriptor(t,k){log+='d';return Reflect.getOwnPropertyDescriptor(t,k)},get(t,k){log+=k;return Reflect.get(t,k)}});await 0;const b=Function.prototype.bind.call(p,{base:2},3);return [b(4),b.name,b.length,log]`,initial=run(source),expected={ok:true,returnValue:[9,'bound f',1,'pdlengthname']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<180;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['prototype capture',`let log='';function f(a){return a}const before=Object.getPrototypeOf(f);Object.defineProperty(f,'length',{get(){log+='l';Object.setPrototypeOf(f,null);return 2}});Object.defineProperty(f,'name',{get(){log+='n';return 'renamed'}});await 0;const b=Function.prototype.bind.call(f,null,7);return [Object.getPrototypeOf(b)===before,b.name,b.length,b(),log]`,[true,'bound renamed',1,7,'ln']],
 ['no own length',`let log='';function f(){}delete f.length;const p=new Proxy(f,{getOwnPropertyDescriptor(t,k){log+='d';return Reflect.getOwnPropertyDescriptor(t,k)},get(t,k){log+=k;return Reflect.get(t,k)}});await 0;const b=Function.prototype.bind.call(p,null);return [b.length,log]`,[0,'dname']],
 ['replaced length getter',`let reads=0;function f(){}Object.defineProperty(f,'length',{get(){reads++;Object.defineProperty(f,'length',{value:99});return 4}});await 0;const b=f.bind(null,1);return [b.length,reads]`,[3,1]],
 ['abrupt identity',`let reads=0;const marker={};function f(){}Object.defineProperty(f,'length',{get(){reads++;throw marker}});Object.defineProperty(f,'name',{get(){reads+=10;return 'x'}});await 0;try{f.bind(null)}catch(e){return [e===marker,reads]}`,[true,1]],
 ['construction',`function F(a,b){this.sum=a+b}const p=new Proxy(F,{get(t,k){return Reflect.get(t,k)}});await 0;const B=Function.prototype.bind.call(p,null,2),v=new B(3);return [v.sum,v instanceof F,v instanceof B,B.length]`,[5,true,true,1]],
 ['nested bound construction',`function F(a,b){this.value=a+b;this.target=new.target===F}await 0;const B=F.bind(null,2).bind(null,3),v=new B();return [v.value,v.target,v instanceof F]`,[5,true,true]],
 ['alternate newTarget',`function F(a,b){this.value=a+b;this.target=new.target===G}function G(){}await 0;const B=F.bind(null,2),v=Reflect.construct(B,[3],G);return [v.value,v.target,Object.getPrototypeOf(v)===G.prototype]`,[5,true,true]],
 ['throwing construct trap',`const marker={};let calls=0;const p=new Proxy(function(){},{construct(){calls++;throw marker}});await 0;const B=p.bind(null);try{new B()}catch(e){return [e===marker,calls]}`,[true,1]],
 ['arrow remains nonconstructible',`const f=(a,b)=>a+b;Object.defineProperty(f,'length',{get(){return 2}});await 0;const b=f.bind(null,3);try{new b()}catch(e){return [b(4),e instanceof TypeError,b.length]}`,[7,true,1]],
 ['non-numeric metadata',`function f(){}Object.defineProperties(f,{length:{get(){return {valueOf(){throw 'coerced'}}}},name:{get(){return {toString(){throw 'coerced'}}}}});await 0;const b=f.bind(null);return [b.length,b.name]`,[0,'bound ']],
 ['nested binding',`let calls=0;function f(a){return this.x+a}Object.defineProperty(f,'name',{get(){calls++;return 'f'}});await 0;const b=f.bind({x:2},3).bind({x:9});return [b(),b.name,calls]`,[5,'bound bound f',1]]
] as const)('retains Function.bind %s',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<180;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('independently restores captured Function.bind prototype and metadata',async()=>{
 const source=`let calls=0;function f(a){return a}const before=Object.getPrototypeOf(f);Object.defineProperty(f,'length',{get(){calls++;Object.setPrototypeOf(f,null);return 2}});await 0;const b=Function.prototype.bind.call(f,null,7);return [Object.getPrototypeOf(b)===before,b.length,b(),calls]`,expected={ok:true,returnValue:[true,1,7,1]},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  if(!Object.values(snapshot.heap as Record<string,any>).some(f=>f.kind==='reflection-frame'&&f.operation==='Function.bind'&&f.call!==undefined))continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No Function.bind checkpoint');
});

it('independently restores bound construction',async()=>{
 const source=`let calls=0;function F(a){calls++;this.value=a}const p=new Proxy(F,{get(t,k){return Reflect.get(t,k)}});const B=Function.prototype.bind.call(p,null,7);await 0;const v=new B();return [v.value,calls,v instanceof F]`,expected={ok:true,returnValue:[7,1,true]},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  if(!Object.values(snapshot.heap as Record<string,any>).some(f=>f.kind==='reflection-frame'&&f.operation==='Bound.construct'&&f.call!==undefined))continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No bound construction checkpoint');
});
