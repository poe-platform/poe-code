import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['select','selectRange'])('retains PluralRules.%s across one-step checkpoints',async method=>{
 const range=method==='selectRange';
 const source=`const f=new Intl.PluralRules('en');let calls=0;const a={valueOf(){calls++;return '1'}},b={valueOf(){calls++;return 2n}};await 0;return [f.${method}(a${range?',b':''}),calls]`,initial=run(source),expected={ok:true,returnValue:[range?'other':'one',range?2:1]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['exact fractional text',`await 0;return f.select({valueOf(){return '1.0000000000000000001'}})`,'other'],
 ['bigint input work',`await 0;return f.select(12345678901234567890n)`,'other'],
 ['replaced exotic getter',`let calls=0;const value={get [Symbol.toPrimitive](){calls++;Object.defineProperty(this,Symbol.toPrimitive,{value(){throw 'repeat'}});return function(hint){calls++;return hint==='number'?'1':'wrong'}}};await 0;return [f.select(value),calls]`,['one',2]],
 ['ordinary fallback',`let log='';const value={valueOf(){log+='v';return {}},get toString(){log+='g';return function(){log+='s';return '1'}}};await 0;return [f.select(value),log]`,['one','vgs']],
 ['range conversion order',`let log='';const first={valueOf(){log+='a';return 1}},second={valueOf(){log+='b';first.valueOf=()=>{throw 'repeat'};return 2}};await 0;return [f.selectRange(first,second),log]`,['other','ab']],
 ['NaN range converts endpoint',`let calls=0;await 0;try{f.selectRange(NaN,{valueOf(){calls++;return 2}})}catch(e){return [e.name,calls]}`,['RangeError',1]],
 ['missing endpoint precedes conversion',`let calls=0;await 0;try{f.selectRange({valueOf(){calls++;return 1}},undefined)}catch(e){return [e.name,calls]}`,['TypeError',0]],
 ['receiver before input',`let calls=0;await 0;try{f.select.call({}, {valueOf(){calls++;return 1}})}catch(e){return [e.name,calls]}`,['TypeError',0]],
 ['thrown identity',`const marker={};const value={valueOf(){throw marker}};await 0;try{f.select(value)}catch(e){return e===marker}`,true],
 ['symbol input',`let calls=0;const value={valueOf(){calls++;return Symbol()}};await 0;try{f.select(value)}catch(e){return [e.name,calls]}`,['TypeError',1]],
 ['raw missing input',`await 0;return f.select()`,'other'],
 ['indirect method',`let calls=0;await 0;return [Reflect.apply(f.select,f,[{valueOf(){calls++;return 1}}]),calls]`,['one',1]],
 ['promise callback',`await 0;return await Promise.resolve({valueOf(){return 1}}).then(f.select.bind(f))`,'one'],
 ['nondecimal overflow',`await 0;return f.select('0x1'+'0'.repeat(256))`,'other']
] as const)('retains PluralRules %s across repeated checkpoints',async(_name,body,returnValue)=>{
 const source=`const f=new Intl.PluralRules('en',{maximumFractionDigits:20});${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<240;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:4})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('independently restores a converted range endpoint while charging its input',async()=>{
 const source=`const f=new Intl.PluralRules('en');let calls=0;const a={valueOf(){calls++;return '11'}},b={valueOf(){calls++;return '22'}};await 0;return [f.selectRange(a,b),calls]`,initial=run(source),expected={ok:true,returnValue:['other',2]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='Intl.PluralRules.selectRange'&&heap[f.state.id].entries.index===1);
  if(frame===undefined)continue;
  const state=heap[frame.state.id].entries,current=heap[state.current.id].entries;
  if(current.phase!=='cost'||current.index!==1)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No PluralRules endpoint cost checkpoint');
});
