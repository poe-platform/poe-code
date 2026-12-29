import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it('invokes Promise.try callback before constructing its result under the current specification',async()=>{
 const source=`let log='';function C(executor){log+='c';executor(v=>{log+='r';this.value=v},()=>{});log+='e'}const p=Promise.try.call(C,()=>{log+='b';return 7});return [p.value,log]`;
 expect(await run(source)).toMatchObject({ok:true,returnValue:[7,'bcer']});
});

it.each([
 ['reject',`let log='';function C(executor){log+='c';executor(()=>{},v=>{log+='r';this.value=v});log+='e'}await 0;const p=Promise.reject.call(C,7);return [p.value,log]`,[7,'cer']],
 ['withResolvers',`let log='';function C(executor){log+='c';executor(v=>{log+='r';this.value=v},()=>{});log+='e'}await 0;const c=Promise.withResolvers.call(C);c.resolve(7);return [c.promise.value,log]`,[7,'cer']],
 ['try',`let log='';function C(executor){log+='c';executor(v=>{log+='r';this.value=v},()=>{});log+='e'}await 0;const p=Promise.try.call(C,()=>{log+='b';return 7});return [p.value,log]`,[7,'bcer']]
] as const)('retains Promise.%s construction and settlement',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;await initial;
 for(let slice=0;slice<180;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['try preserves an existing promise',`let calls=0;const p=Promise.resolve(7);await 0;return [Promise.try(()=>{calls++;return p})===p,calls]`,[true,1]],
 ['try rejection',`let log='';const marker={};function C(e){log+='c';e(()=>{},x=>{log+='r';this.error=x});log+='e'}await 0;const p=Promise.try.call(C,()=>{log+='b';throw marker});return [p.error===marker,log]`,[true,'bcer']],
 ['try async callback',`let calls=0;await 0;return [await Promise.try(async(x)=>{calls++;return x+1},6),calls]`,[7,1]],
 ['try non-callable',`await 0;try{await Promise.try(0)}catch(e){return e instanceof TypeError}`,true],
 ['try primitive receiver',`let calls=0;await 0;try{Promise.try.call(0,()=>{calls++})}catch(e){return [e instanceof TypeError,calls]}`,[true,0]],
 ['try non-constructor receiver',`let calls=0;await 0;try{Promise.try.call({},()=>{calls++;return 1})}catch(e){return [e instanceof TypeError,calls]}`,[true,1]],
 ['reject original reason',`const marker={};await 0;try{await Promise.reject(marker)}catch(e){return e===marker}`,true],
 ['withResolvers builtin',`await 0;const c=Promise.withResolvers();c.resolve(7);return [await c.promise,Object.keys(c).join(',')]`,[7,'promise,resolve,reject']],
 ['try resolver throws',`const marker={};let log='';function C(e){log+='c';e(()=>{log+='r';throw marker},()=>{log+='x'})}await 0;try{Promise.try.call(C,()=>{log+='b';return 7})}catch(e){return [e===marker,log]}`,[true,'bcr']]
] as const)('retains %s across one-step checkpoints',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<180;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['reject','withResolvers','try'] as const)('independently restores Promise.%s construction',async method=>{
 const source=`let log='';function C(e){log+='c';e(v=>{log+='r';this.value=v},v=>{log+='x';this.value=v});log+='e'}await 0;const p=${method==='withResolvers'?'Promise.withResolvers.call(C).promise':method==='try'?"Promise.try.call(C,()=>{log+='b';throw 7})":'Promise.reject.call(C,7)'};return [p.value,log]`,expected={ok:true,returnValue:method==='withResolvers'?[undefined,'ce']:method==='try'?[7,'bcex']:[7,'cex']},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  if(!Object.values(snapshot.heap as Record<string,any>).some(f=>f.kind==='reflection-frame'&&f.operation===`Promise.${method}`&&f.call?.construct))continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No Promise factory construction checkpoint');
});
