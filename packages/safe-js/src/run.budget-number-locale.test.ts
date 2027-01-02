import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['1234.5','1234n'])('retains numeric locale formatting of %s across one-step checkpoints',async input=>{
 const source=`const value=${input};await 0;return value.toLocaleString('en')`,initial=run(source),expected={ok:true,returnValue:input==='1234n'?'1,234':'1,234.5'};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<200;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['locale and option conversion',`let log='';const locales=[{toString(){log+='l';return 'en'}}];const options={get style(){log+='s';return {toString(){log+='c';return 'percent'}}},get minimumFractionDigits(){log+='f';return {valueOf(){log+='v';return 1}}}};await 0;return [(0.5).toLocaleString(locales,options),log]`,['50.0%','lscfv']],
 ['currency conversion once',`let calls=0;const currency={get toString(){calls++;Object.defineProperty(this,'toString',{value(){throw 'repeat'}});return function(){calls++;return 'USD'}}};await 0;return [(7n).toLocaleString('en',{style:'currency',currency}),calls]`,['$7.00',2]],
 ['digit read and conversion order',`let log='';const options={roundingPriority:'morePrecision',get minimumFractionDigits(){log+='f';return {valueOf(){log+='F';return 1}}},get minimumSignificantDigits(){log+='s';return {valueOf(){log+='S';return 2}}},get maximumSignificantDigits(){log+='m';return {valueOf(){log+='M';return 3}}}};await 0;return [(12).toLocaleString('en',options),log]`,['12.0','fsmSMF']],
 ['ignored fraction conversion',`let calls=0;const options={minimumSignificantDigits:2,get minimumFractionDigits(){calls++;return {valueOf(){throw 'unused'}}}};await 0;return [(7n).toLocaleString('en',options),calls]`,['7.0',1]],
 ['rounding option conversion',`let calls=0;const options={minimumFractionDigits:0,maximumFractionDigits:0,roundingMode:{toString(){calls++;return 'floor'}},useGrouping:false};await 0;return [(12.9).toLocaleString('en',options),calls]`,['12',1]],
 ['unit and grouping',`await 0;return (1234n).toLocaleString('en',{style:'unit',unit:'meter',useGrouping:false})`,'1234 m'],
 ['primitive options',`Number.prototype.minimumFractionDigits=1;await 0;return (7).toLocaleString('en',1)`,'7.0'],
 ['invalid currency before later reads',`let calls=0;await 0;try{(7).toLocaleString('en',{currency:'invalid',get unit(){calls++}})}catch(e){return [e.name,calls]}`,['RangeError',0]],
 ['invalid rounding before later reads',`let calls=0;await 0;try{(7).toLocaleString('en',{roundingIncrement:3,get roundingMode(){calls++}})}catch(e){return [e.name,calls]}`,['RangeError',0]],
 ['conversion throw identity',`const reason={};let calls=0;await 0;try{(7n).toLocaleString('en',{minimumIntegerDigits:{valueOf(){calls++;throw reason}},get minimumFractionDigits(){calls+=10}})}catch(e){return [e===reason,calls]}`,[true,1]],
 ['receiver before locale reads',`let calls=0;await 0;try{Number.prototype.toLocaleString.call(7n,{get length(){calls++}})}catch(e){return [e.name,calls]}`,['TypeError',0]],
 ['indirect boxed bigint',`const method=BigInt.prototype.toLocaleString.bind(Object(1234n),'en');await 0;return Reflect.apply(method,null,[{useGrouping:false}])`,'1234'],
 ['NaN',`await 0;return [NaN].map(x=>x.toLocaleString('en'))`,['NaN']],
 ['positive infinity',`await 0;return [Infinity].map(x=>x.toLocaleString('en'))`,['∞']],
 ['negative infinity',`await 0;return [-Infinity].map(x=>x.toLocaleString('en'))`,['-∞']],
 ['negative zero',`await 0;return [-0].map(x=>x.toLocaleString('en'))`,['-0']]
] as const)('retains numeric locale %s across repeated checkpoints',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<200;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:5})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('independently restores completed digit conversions and formatting progress',async()=>{
 const source=`let calls=0;const options={minimumFractionDigits:{valueOf(){calls++;return 1}},maximumFractionDigits:{valueOf(){calls++;return 2}}};await 0;return [(7).toLocaleString('en',options),calls]`,initial=run(source),expected={ok:true,returnValue:['7.0',2]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:3})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='Number.toLocaleString'&&heap[f.state.id].entries.index>0);
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No numeric locale formatting checkpoint');
});
