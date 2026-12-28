import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it('continues from construction into formatting with the same execution budget',async()=>{
 const source=`let log='';const f=new Intl.NumberFormat('en',{minimumIntegerDigits:{valueOf(){log+='c';return 2}}});return [f.format({valueOf(){log+='v';return 7}}),log]`,expected={ok:true,returnValue:['07','cv']};
 expect(await run(source)).toMatchObject(expected);
 let snapshot:RunSnapshot|undefined,result;
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['format','formatToParts','formatRange','formatRangeToParts'] as const)('retains NumberFormat.%s across one-step checkpoints',async method=>{
 const range=method.includes('Range'),parts=method.endsWith('Parts');
 const source=`const f=new Intl.NumberFormat('en');let calls=0;const a={valueOf(){calls++;return '1'}},b={valueOf(){calls++;return 2n}};await 0;const result=f.${method}(a${range?',b':''});return [${parts?"result.map(p=>p.value).join('')":'result'},calls]`,initial=run(source),expected={ok:true,returnValue:[range?'1–2':'1',range?2:1]};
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
 ['exact decimal text',`await 0;return f.format({valueOf(){return '12345678901234567890'}})`,'12,345,678,901,234,567,890'],
 ['bigint input work',`await 0;return f.format(12345678901234567890n)`,'12,345,678,901,234,567,890'],
 ['replaced exotic getter',`let calls=0;const value={get [Symbol.toPrimitive](){calls++;Object.defineProperty(this,Symbol.toPrimitive,{value(){throw 'repeat'}});return function(hint){calls++;return hint==='number'?'7':'wrong'}}};await 0;return [f.format(value),calls]`,['7',2]],
 ['range conversion order',`let log='';const first={valueOf(){log+='a';return 1}},second={valueOf(){log+='b';first.valueOf=()=>{throw 'repeat'};return 2}};await 0;return [f.formatRange(first,second),log]`,['1–2','ab']],
 ['NaN range still converts endpoint',`let calls=0;await 0;try{f.formatRange(NaN,{valueOf(){calls++;return 2}})}catch(e){return [e.name,calls]}`,['RangeError',1]],
 ['missing endpoint precedes conversion',`let calls=0;await 0;try{f.formatRange({valueOf(){calls++;return 1}},undefined)}catch(e){return [e.name,calls]}`,['TypeError',0]],
 ['receiver before input',`let calls=0;await 0;try{f.formatToParts.call({}, {valueOf(){calls++;return 1}})}catch(e){return [e.name,calls]}`,['TypeError',0]],
 ['thrown identity',`const marker={};const value={valueOf(){throw marker}};await 0;try{f.format(value)}catch(e){return e===marker}`,true],
 ['symbol input',`let calls=0;const value={valueOf(){calls++;return Symbol()}};await 0;try{f.format(value)}catch(e){return [e.name,calls]}`,['TypeError',1]],
 ['raw missing input',`await 0;return f.format()`,'NaN'],
 ['negative zero',`await 0;return f.format({valueOf(){return -0}})`,'-0'],
 ['bound format ignores this',`const format=f.format;let calls=0;await 0;return [Reflect.apply(format,{},[{valueOf(){calls++;return 7}}]),calls]`,['7',1]],
 ['promise callback',`await 0;return await Promise.resolve({valueOf(){return 7}}).then(f.format)`,'7'],
 ['range parts source',`await 0;return f.formatRangeToParts(1,2).map(p=>[p.type,p.value,p.source])`,[['integer','1','startRange'],['literal','–','shared'],['integer','2','endRange']]]
] as const)('retains NumberFormat %s across repeated checkpoints',async(_name,body,returnValue)=>{
 const source=`const f=new Intl.NumberFormat('en');${body}`,initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('independently restores a converted range endpoint while charging its input',async()=>{
 const source=`const f=new Intl.NumberFormat('en');let calls=0;const a={valueOf(){calls++;return '11'}},b={valueOf(){calls++;return '22'}};await 0;return [f.formatRange(a,b),calls]`,initial=run(source),expected={ok:true,returnValue:['11–22',2]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='Intl.NumberFormat.formatRange'&&heap[f.state.id].entries.index===1);
  if(frame===undefined)continue;
  const state=heap[frame.state.id].entries,current=heap[state.current.id].entries;
  if(current.phase!=='cost'||current.index!==1)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No NumberFormat endpoint cost checkpoint');
});
