import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['DisposableStack','AsyncDisposableStack'] as const)('retains %s construction across one-step checkpoints',async kind=>{
 const source=`await 0;const s=new ${kind}();return [s.disposed,Object.getPrototypeOf(s)===${kind}.prototype]`,initial=run(source),expected={ok:true,returnValue:[false,true]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['DisposableStack','AsyncDisposableStack'].flatMap(kind=>[
 {kind,name:'subclass',body:`class Sub extends ${kind}{}const s=new Sub();return [s instanceof Sub,s.disposed]`,expected:[true,false]},
 {kind,name:'bound constructor',body:`const B=${kind}.bind(null);const s=new B();return [Object.getPrototypeOf(s)===${kind}.prototype,s.disposed]`,expected:[true,false]},
 {kind,name:'primitive prototype',body:`let log='';const t=new Proxy(function(){},{get(t,k){if(k==='prototype'){log+='p';return null}return t[k]}});const s=Reflect.construct(${kind},[],t);return [Object.getPrototypeOf(s)===${kind}.prototype,log]`,expected:[true,'p']},
 {kind,name:'throwing prototype',body:`let log='';const e={},t=new Proxy(function(){},{get(t,k){if(k==='prototype'){log+='p';throw e}return t[k]}});try{Reflect.construct(${kind},[],t)}catch(x){log+=x===e?'e':'wrong'}await 0;return log`,expected:'pe'},
 {kind,name:'revoked default realm',body:`let log='';const t=Proxy.revocable(function(){},{get(t,k){if(k==='prototype'){log+='p';r.revoke();return null}return t[k]}}),r=t;try{Reflect.construct(${kind},[],t.proxy)}catch(e){log+=e instanceof TypeError?'e':'wrong'}await 0;return log`,expected:'pe'},
 {kind,name:'callable prototype',body:`const p=()=>{},t=new Proxy(function(){},{get(t,k){return k==='prototype'?p:t[k]}});return Object.getPrototypeOf(Reflect.construct(${kind},[],t))===p`,expected:true}
]))('retains $kind construction with $name',async({body,expected})=>{
 const source=`await 0;${body}`,initial=run(source),outcome={ok:true,returnValue:expected};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(outcome);
 for(let slice=0;slice<180;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(outcome);
});

it.each(['DisposableStack','AsyncDisposableStack'] as const)('independently restores %s prototype traversal',async kind=>{
 const source=`let calls=0;const p={},t=new Proxy(new Proxy(function(){},{get(t,k){if(k==='prototype'){calls++;return p}return t[k]}}),{});await 0;const s=Reflect.construct(${kind},[],t);return [Object.getPrototypeOf(s)===p,calls]`,initial=run(source),expected={ok:true,returnValue:[true,1]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  if(!Object.values(snapshot.heap as Record<string,any>).some(node=>node.kind==='reflection-frame'&&node.operation===`${kind}.create`&&node.call===undefined))continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No constructor checkpoint');
});

it.each(['DisposableStack','AsyncDisposableStack'] as const)('retains %s newTarget lookup across one-step checkpoints',async kind=>{
 const source=`let log='';const p={};const t=new Proxy(function(){},{get(target,key){if(key==='prototype'){log+='p';return p}return target[key]}});await 0;const s=Reflect.construct(${kind},[],t);return [Object.getPrototypeOf(s)===p,log]`,initial=run(source),expected={ok:true,returnValue:[true,'p']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<140;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
