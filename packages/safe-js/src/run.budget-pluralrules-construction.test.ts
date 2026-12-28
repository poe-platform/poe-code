import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it('continues from construction into selection with the same execution budget',async()=>{
 const source=`let log='';const f=new Intl.PluralRules('en',{type:{toString(){log+='c';return 'ordinal'}}});return [f.select({valueOf(){log+='v';return 2}}),log]`,expected={ok:true,returnValue:['two','cv']};
 expect(await run(source)).toMatchObject(expected);
 let snapshot:RunSnapshot|undefined,result;
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:4})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([1,2])('retains PluralRules construction across %s-step checkpoints',async maxSteps=>{
 const source=`let log='';const locales={get length(){log+='l';return 1},get 0(){log+='v';return {toString(){log+='s';return 'en'}}}};const options={get type(){log+='t';return {toString(){log+='c';return 'ordinal'}}},get minimumIntegerDigits(){log+='d';return {valueOf(){log+='n';return 1}}}};await 0;const f=new Intl.PluralRules(locales,options);return [f.select(1),log]`,initial=run(source),expected={ok:true,returnValue:['one','lvstcdn']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<180;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['replaced option getter',`let calls=0;const options={get type(){calls++;Object.defineProperty(this,'type',{value:'invalid'});return {toString(){calls++;return 'ordinal'}}}};await 0;return [new Intl.PluralRules('en',options).resolvedOptions().type,calls]`,['ordinal',2]],
 ['significant digit conversion',`let calls=0;const options={minimumSignificantDigits:{valueOf(){calls++;return 3}}};await 0;return [new Intl.PluralRules('en',options).resolvedOptions().minimumSignificantDigits,calls]`,[3,1]],
 ['rounding priority',`await 0;return new Intl.PluralRules('en',{roundingPriority:'morePrecision',maximumSignificantDigits:3}).resolvedOptions().roundingPriority`,'morePrecision'],
 ['compact notation',`await 0;return new Intl.PluralRules('en',{notation:'compact',compactDisplay:'long'}).resolvedOptions().notation`,'compact'],
 ['primitive options',`Number.prototype.minimumIntegerDigits=2;await 0;return new Intl.PluralRules('en',7).resolvedOptions().minimumIntegerDigits`,2],
 ['prototype before locale and options',`let log='';const proto=Object.create(Intl.PluralRules.prototype),target=new Proxy(function(){},{get(t,k){if(k==='prototype'){log+='p';return proto}return Reflect.get(t,k)}}),locales=[{toString(){log+='l';return 'en'}}],options={get minimumIntegerDigits(){log+='d';return 2}};await 0;const f=Reflect.construct(Intl.PluralRules,[locales,options],target);return [Object.getPrototypeOf(f)===proto,f.resolvedOptions().minimumIntegerDigits,log]`,[true,2,'pld']],
 ['non-object selected prototype',`function Target(){}Target.prototype=1;await 0;const f=Reflect.construct(Intl.PluralRules,['en'],Target);return Object.getPrototypeOf(f)===Intl.PluralRules.prototype`,true],
 ['abrupt identity',`const marker={};let calls=0;const options={get minimumIntegerDigits(){calls++;return {valueOf(){throw marker}}},get maximumFractionDigits(){calls+=10}};await 0;try{new Intl.PluralRules('en',options)}catch(e){return [e===marker,calls]}`,[true,1]],
 ['invalid type stops later reads',`let calls=0;await 0;try{new Intl.PluralRules('en',{type:'invalid',get minimumIntegerDigits(){calls++}})}catch(e){return [e.name,calls]}`,['RangeError',0]],
 ['call without new stops option reads',`let calls=0;await 0;try{Intl.PluralRules('en',{get type(){calls++}})}catch(e){return [e.name,calls]}`,['TypeError',0]]
] as const)('retains PluralRules %s',async(_name,source,returnValue)=>{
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

it('independently restores the allocated plural rules and selected prototype',async()=>{
 const source=`let calls=0,proto=Intl.PluralRules.prototype;for(let i=0;i<6;i++)proto=Object.create(proto);function Target(){}Target.prototype=proto;const options={get minimumIntegerDigits(){calls++;return 2}};await 0;const f=Reflect.construct(Intl.PluralRules,['en',options],Target);return [Object.getPrototypeOf(f)===proto,f.resolvedOptions().minimumIntegerDigits,calls]`,initial=run(source),expected={ok:true,returnValue:[true,2,1]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='Intl.PluralRules.create'&&heap[f.state.id].entries.phase==='install');
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No PluralRules prototype installation checkpoint');
});
