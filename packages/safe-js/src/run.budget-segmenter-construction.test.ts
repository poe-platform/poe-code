import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([1,2])('retains Segmenter construction across %s-step checkpoints',async maxSteps=>{
 const source=`let log='';const locales=[{toString(){log+='l';return 'en'}}],options={get granularity(){log+='g';return {toString(){log+='c';return 'word'}}}};await 0;const f=new Intl.Segmenter(locales,options);return [f.resolvedOptions().granularity,log]`,initial=run(source),expected={ok:true,returnValue:['word','lgc']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['replaced getter',`let calls=0;const options={get granularity(){calls++;Object.defineProperty(this,'granularity',{value:'invalid'});return {toString(){calls++;return 'word'}}}};await 0;return [new Intl.Segmenter('en',options).resolvedOptions().granularity,calls]`,['word',2]],
 ['option ordering',`let log='';const options={get localeMatcher(){log+='m';return {toString(){log+='M';return 'lookup'}}},get granularity(){log+='g';return {toString(){log+='G';return 'sentence'}}}};await 0;return [new Intl.Segmenter('en',options).resolvedOptions().granularity,log]`,['sentence','mMgG']],
 ['primitive options',`let calls=0;Object.defineProperty(Number.prototype,'granularity',{get(){calls++;return 'word'}});await 0;try{new Intl.Segmenter('en',7)}catch(e){return [e.name,calls]}`,['TypeError',0]],
 ['null options after locales',`let calls=0;const locales=[{toString(){calls++;return 'en'}}];await 0;try{new Intl.Segmenter(locales,null)}catch(e){return [e.name,calls]}`,['TypeError',1]],
 ['prototype before locale and options',`let log='';const proto=Object.create(Intl.Segmenter.prototype),target=new Proxy(function(){},{get(t,k){if(k==='prototype'){log+='p';return proto}return Reflect.get(t,k)}}),locales=[{toString(){log+='l';return 'en'}}],options={get granularity(){log+='g';return 'word'}};await 0;const f=Reflect.construct(Intl.Segmenter,[locales,options],target);return [Object.getPrototypeOf(f)===proto,f.resolvedOptions().granularity,log]`,[true,'word','plg']],
 ['non-object prototype',`function Target(){}Target.prototype=1;await 0;const f=Reflect.construct(Intl.Segmenter,['en'],Target);return Object.getPrototypeOf(f)===Intl.Segmenter.prototype`,true],
 ['abrupt identity',`const marker={};let calls=0;const options={get localeMatcher(){calls++;return {toString(){throw marker}}},get granularity(){calls+=10}};await 0;try{new Intl.Segmenter('en',options)}catch(e){return [e===marker,calls]}`,[true,1]],
 ['invalid matcher stops later reads',`let calls=0;await 0;try{new Intl.Segmenter('en',{localeMatcher:'invalid',get granularity(){calls++}})}catch(e){return [e.name,calls]}`,['RangeError',0]],
 ['invalid granularity',`await 0;try{new Intl.Segmenter('en',{granularity:'invalid'})}catch(e){return e.name}`,'RangeError'],
 ['call without new',`let calls=0;await 0;try{Intl.Segmenter('en',{get granularity(){calls++}})}catch(e){return [e.name,calls]}`,['TypeError',0]],
 ['nested construction',`let calls=0;const options={get granularity(){calls++;return new Intl.Segmenter('en',{granularity:'word'}).resolvedOptions().granularity}};await 0;return [new Intl.Segmenter('en',options).resolvedOptions().granularity,calls]`,['word',1]]
] as const)('retains Segmenter %s',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['install','convert'])('independently restores Segmenter during %s',async phase=>{
 const source=`let calls=0,proto=Intl.Segmenter.prototype;for(let i=0;i<6;i++)proto=Object.create(proto);function Target(){}Target.prototype=proto;const options={get granularity(){calls++;return {toString(){calls++;return 'word'}}}};await 0;const f=Reflect.construct(Intl.Segmenter,['en',options],Target);return [Object.getPrototypeOf(f)===proto,f.resolvedOptions().granularity,calls]`,initial=run(source),expected={ok:true,returnValue:[true,'word',2]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  if(!Object.values(heap).some(f=>{
   if(f.kind!=='reflection-frame'||f.operation!=='Intl.Segmenter.create')return false;
   const state=heap[f.state.id].entries;
   return phase==='install'?state.phase==='install':state.phase==='options'&&heap[state.options.id].entries.phase==='convert';
  }))continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error(`No Segmenter ${phase} checkpoint`);
});

it.each(['true','false','"word"','7','Symbol()','1n','null'])('rejects primitive Segmenter options %s after locale conversion',async input=>{
 expect(await run(`let calls=0;try{new Intl.Segmenter([{toString(){calls++;return 'en'}}],${input})}catch(e){return [e.name,calls]}`)).toMatchObject({ok:true,returnValue:['TypeError',1]});
});
