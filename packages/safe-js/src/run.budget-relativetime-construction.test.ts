import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([1,2])('retains RelativeTimeFormat construction across %s-step checkpoints',async maxSteps=>{
 const source=`let log='';const locales=[{toString(){log+='l';return 'en'}}],options={get numeric(){log+='n';return {toString(){log+='c';return 'auto'}}}};await 0;const f=new Intl.RelativeTimeFormat(locales,options);return [f.resolvedOptions().numeric,log]`,initial=run(source),expected={ok:true,returnValue:['auto','lnc']};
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
 ['replaced option getter',`let calls=0;const options={get numeric(){calls++;Object.defineProperty(this,'numeric',{value:'invalid'});return {toString(){calls++;return 'auto'}}}};await 0;return [new Intl.RelativeTimeFormat('en',options).resolvedOptions().numeric,calls]`,['auto',2]],
 ['numbering system conversion',`let calls=0;const options={numberingSystem:{toString(){calls++;return 'arab'}}};await 0;return [new Intl.RelativeTimeFormat('en',options).resolvedOptions().numberingSystem,calls]`,['arab',1]],
 ['option ordering',`let log='';const options={get localeMatcher(){log+='m';return 'lookup'},get numberingSystem(){log+='n';return {toString(){log+='N';return 'latn'}}},get style(){log+='s';return 'short'},get numeric(){log+='a';return 'auto'}};await 0;const f=new Intl.RelativeTimeFormat('en',options);return [f.resolvedOptions().numeric,log]`,['auto','mnNsa']],
 ['primitive options',`Number.prototype.numeric='auto';await 0;return new Intl.RelativeTimeFormat('en',7).resolvedOptions().numeric`,'auto'],
 ['null options after locales',`let calls=0;const locales=[{toString(){calls++;return 'en'}}];await 0;try{new Intl.RelativeTimeFormat(locales,null)}catch(e){return [e.name,calls]}`,['TypeError',1]],
 ['prototype before locale and options',`let log='';const proto=Object.create(Intl.RelativeTimeFormat.prototype),target=new Proxy(function(){},{get(t,k){if(k==='prototype'){log+='p';return proto}return Reflect.get(t,k)}}),locales=[{toString(){log+='l';return 'en'}}],options={get numeric(){log+='n';return 'auto'}};await 0;const f=Reflect.construct(Intl.RelativeTimeFormat,[locales,options],target);return [Object.getPrototypeOf(f)===proto,f.resolvedOptions().numeric,log]`,[true,'auto','pln']],
 ['non-object selected prototype',`function Target(){}Target.prototype=1;await 0;const f=Reflect.construct(Intl.RelativeTimeFormat,['en'],Target);return Object.getPrototypeOf(f)===Intl.RelativeTimeFormat.prototype`,true],
 ['abrupt identity',`const marker={};let calls=0;const options={get style(){calls++;return {toString(){throw marker}}},get numeric(){calls+=10}};await 0;try{new Intl.RelativeTimeFormat('en',options)}catch(e){return [e===marker,calls]}`,[true,1]],
 ['invalid style stops later reads',`let calls=0;await 0;try{new Intl.RelativeTimeFormat('en',{style:'invalid',get numeric(){calls++}})}catch(e){return [e.name,calls]}`,['RangeError',0]],
 ['invalid numbering system stops later reads',`let calls=0;await 0;try{new Intl.RelativeTimeFormat('en',{numberingSystem:'a',get style(){calls++}})}catch(e){return [e.name,calls]}`,['RangeError',0]],
 ['call without new stops option reads',`let calls=0;await 0;try{Intl.RelativeTimeFormat('en',{get numeric(){calls++}})}catch(e){return [e.name,calls]}`,['TypeError',0]]
] as const)('retains RelativeTimeFormat %s',async(_name,source,returnValue)=>{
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

it('independently restores RelativeTimeFormat prototype installation',async()=>{
 const source=`let calls=0,proto=Intl.RelativeTimeFormat.prototype;for(let i=0;i<6;i++)proto=Object.create(proto);function Target(){}Target.prototype=proto;const options={get numeric(){calls++;return 'auto'}};await 0;const f=Reflect.construct(Intl.RelativeTimeFormat,['en',options],Target);return [Object.getPrototypeOf(f)===proto,f.resolvedOptions().numeric,calls]`,initial=run(source),expected={ok:true,returnValue:[true,'auto',1]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='Intl.RelativeTimeFormat.create'&&heap[f.state.id].entries.phase==='install');
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No RelativeTimeFormat installation checkpoint');
});

it('continues from RelativeTimeFormat construction into formatting without replay',async()=>{
 const source=`let calls=0;const f=new Intl.RelativeTimeFormat('en',{numeric:{toString(){calls++;return 'auto'}}});return [f.format({valueOf(){calls++;return -1}},'day'),calls]`,expected={ok:true,returnValue:['yesterday',2]};
 expect(await run(source)).toMatchObject(expected);
 let snapshot:RunSnapshot|undefined,result;
 for(let slice=0;slice<140;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:4})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
