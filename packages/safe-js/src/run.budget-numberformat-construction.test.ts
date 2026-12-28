import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['new Intl.NumberFormat','Intl.NumberFormat'])('retains %s construction across budget checkpoints',async constructor=>{
 const source=`let calls=0;const options={get minimumIntegerDigits(){calls++;return {valueOf(){calls++;return 2}}}};await 0;const formatter=${constructor}('en',options);return [formatter.resolvedOptions().minimumIntegerDigits,calls]`,initial=run(source),expected={ok:true,returnValue:[2,2]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:3})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('independently restores the allocated formatter and selected prototype',async()=>{
 const source=`let calls=0,proto=Intl.NumberFormat.prototype;for(let i=0;i<6;i++)proto=Object.create(proto);function Target(){}Target.prototype=proto;const options={get minimumIntegerDigits(){calls++;return 2}};await 0;const f=Reflect.construct(Intl.NumberFormat,['en',options],Target);return [Object.getPrototypeOf(f)===proto,f.resolvedOptions().minimumIntegerDigits,calls]`,initial=run(source),expected={ok:true,returnValue:[true,2,1]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='Intl.NumberFormat.create'&&heap[f.state.id].entries.phase==='install');
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No NumberFormat prototype installation checkpoint');
});

it.each([
 ['locale before options',`let log='';const locales=[{toString(){log+='l';return 'en'}}],options={get minimumIntegerDigits(){log+='d';return {valueOf(){log+='v';return 2}}}};await 0;return [new Intl.NumberFormat(locales,options).resolvedOptions().minimumIntegerDigits,log]`,[2,'ldv']],
 ['replaced option getter',`let calls=0;const options={get notation(){calls++;Object.defineProperty(this,'notation',{value:'invalid'});return {toString(){calls++;return 'scientific'}}}};await 0;return [new Intl.NumberFormat('en',options).resolvedOptions().notation,calls]`,['scientific',2]],
 ['significant digit conversion',`let calls=0;const options={minimumSignificantDigits:{valueOf(){calls++;return 3}}};await 0;return [new Intl.NumberFormat('en',options).resolvedOptions().minimumSignificantDigits,calls]`,[3,1]],
 ['rounding priority',`await 0;return new Intl.NumberFormat('en',{roundingPriority:'morePrecision',maximumSignificantDigits:3}).resolvedOptions().roundingPriority`,'morePrecision'],
 ['currency defaults',`await 0;return new Intl.NumberFormat('en',{style:'currency',currency:'JPY'}).resolvedOptions().maximumFractionDigits`,0],
 ['primitive options',`Number.prototype.minimumIntegerDigits=2;await 0;return new Intl.NumberFormat('en',7).resolvedOptions().minimumIntegerDigits`,2],
 ['prototype before locale and options',`let log='';const proto=Object.create(Intl.NumberFormat.prototype),target=new Proxy(function(){},{get(t,k){if(k==='prototype'){log+='p';return proto}return Reflect.get(t,k)}}),locales=[{toString(){log+='l';return 'en'}}],options={get minimumIntegerDigits(){log+='d';return 2}};await 0;const f=Reflect.construct(Intl.NumberFormat,[locales,options],target);return [Object.getPrototypeOf(f)===proto,f.resolvedOptions().minimumIntegerDigits,log]`,[true,2,'pld']],
 ['deep selected prototype',`let proto=Intl.NumberFormat.prototype;for(let i=0;i<6;i++)proto=Object.create(proto);function Target(){}Target.prototype=proto;await 0;const f=Reflect.construct(Intl.NumberFormat,['en'],Target);return [Object.getPrototypeOf(f)===proto,f.resolvedOptions().style]`,[true,'decimal']],
 ['abrupt identity',`const marker={};let calls=0;const options={get minimumIntegerDigits(){calls++;return {valueOf(){throw marker}}},get maximumFractionDigits(){calls+=10}};await 0;try{new Intl.NumberFormat('en',options)}catch(e){return [e===marker,calls]}`,[true,1]],
 ['invalid currency stops later reads',`let calls=0;await 0;try{new Intl.NumberFormat('en',{style:'currency',get currencyDisplay(){calls++}})}catch(e){return [e.name,calls]}`,['TypeError',0]]
] as const)('retains NumberFormat %s',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
