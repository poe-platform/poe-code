import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([1,2])('retains ListFormat construction across %s-step checkpoints',async maxSteps=>{
 const source=`let log='';const locales=[{toString(){log+='l';return 'en'}}],options={get type(){log+='t';return {toString(){log+='c';return 'disjunction'}}}};await 0;const f=new Intl.ListFormat(locales,options);return [f.resolvedOptions().type,log]`,initial=run(source),expected={ok:true,returnValue:['disjunction','ltc']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<140;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['replaced option getter',`let calls=0;const options={get type(){calls++;Object.defineProperty(this,'type',{value:'invalid'});return {toString(){calls++;return 'disjunction'}}}};await 0;return [new Intl.ListFormat('en',options).resolvedOptions().type,calls]`,['disjunction',2]],
 ['option ordering',`let log='';const options={get localeMatcher(){log+='m';return {toString(){log+='M';return 'lookup'}}},get type(){log+='t';return {toString(){log+='T';return 'unit'}}},get style(){log+='s';return {toString(){log+='S';return 'short'}}}};await 0;const f=new Intl.ListFormat('en',options);return [f.resolvedOptions().type,f.resolvedOptions().style,log]`,['unit','short','mMtTsS']],
 ['primitive options after locales',`let calls=0;const locales=[{toString(){calls++;return 'en'}}];await 0;try{new Intl.ListFormat(locales,7)}catch(e){return [e.name,calls]}`,['TypeError',1]],
 ['null options after locales',`let calls=0;const locales=[{toString(){calls++;return 'en'}}];await 0;try{new Intl.ListFormat(locales,null)}catch(e){return [e.name,calls]}`,['TypeError',1]],
 ['prototype before locale and options',`let log='';const proto=Object.create(Intl.ListFormat.prototype),target=new Proxy(function(){},{get(t,k){if(k==='prototype'){log+='p';return proto}return Reflect.get(t,k)}}),locales=[{toString(){log+='l';return 'en'}}],options={get type(){log+='t';return 'disjunction'}};await 0;const f=Reflect.construct(Intl.ListFormat,[locales,options],target);return [Object.getPrototypeOf(f)===proto,f.resolvedOptions().type,log]`,[true,'disjunction','plt']],
 ['non-object selected prototype',`function Target(){}Target.prototype=1;await 0;const f=Reflect.construct(Intl.ListFormat,['en'],Target);return Object.getPrototypeOf(f)===Intl.ListFormat.prototype`,true],
 ['abrupt identity',`const marker={};let calls=0;const options={get type(){calls++;return {toString(){throw marker}}},get style(){calls+=10}};await 0;try{new Intl.ListFormat('en',options)}catch(e){return [e===marker,calls]}`,[true,1]],
 ['invalid type stops later reads',`let calls=0;await 0;try{new Intl.ListFormat('en',{type:'invalid',get style(){calls++}})}catch(e){return [e.name,calls]}`,['RangeError',0]],
 ['invalid style',`await 0;try{new Intl.ListFormat('en',{style:'invalid'})}catch(e){return e.name}`,'RangeError'],
 ['call without new stops option reads',`let calls=0;await 0;try{Intl.ListFormat('en',{get type(){calls++}})}catch(e){return [e.name,calls]}`,['TypeError',0]]
] as const)('retains ListFormat %s',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:4})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['install','convert'])('independently restores ListFormat during %s',async phase=>{
 const source=`let calls=0,proto=Intl.ListFormat.prototype;for(let i=0;i<6;i++)proto=Object.create(proto);function Target(){}Target.prototype=proto;const options={get type(){calls++;return {toString(){calls++;return 'disjunction'}}}};await 0;const f=Reflect.construct(Intl.ListFormat,['en',options],Target);return [Object.getPrototypeOf(f)===proto,f.resolvedOptions().type,calls]`,initial=run(source),expected={ok:true,returnValue:[true,'disjunction',2]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>{
   if(f.kind!=='reflection-frame'||f.operation!=='Intl.ListFormat.create')return false;
   const state=heap[f.state.id].entries;
   return phase==='install'?state.phase==='install':state.phase==='options'&&heap[state.options.id].entries.phase==='convert';
  });
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error(`No ListFormat ${phase} checkpoint`);
});
