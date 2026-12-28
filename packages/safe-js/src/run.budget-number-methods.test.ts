import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
 ['toString',`(15).toString(argument)`,'f'],
 ['toFixed',`(1.25).toFixed(argument)`,'1.25'],
 ['toExponential',`(12).toExponential(argument)`,'1.20e+1'],
 ['toPrecision',`(12).toPrecision(argument)`,'12'],
 ['BigInt.toString',`(15n).toString(argument)`,'f']
] as const)('retains %s conversion across one-step checkpoints',async(name,expression,value)=>{
 const source=`let calls=0;const argument={valueOf(){calls++;return ${name.endsWith('toString')?16:2}}};await 0;return [${expression},calls]`,initial=run(source),expected={ok:true,returnValue:[value,1]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['replaced radix getter',`let calls=0;const radix={get valueOf(){calls++;Object.defineProperty(this,'valueOf',{value(){throw 'repeat'}});return function(){calls++;return 16}}};await 0;return [(31n).toString(radix),calls]`,['1f',2]],
 ['ordinary conversion fallback',`let log='';const digits={valueOf(){log+='v';return {}},toString(){log+='s';return '2'}};await 0;return [(1.25).toFixed(digits),log]`,['1.25','vs']],
 ['exotic hint',`let hint;const digits={[Symbol.toPrimitive](h){hint=h;return 2}};await 0;return [(12).toExponential(digits),hint]`,['1.20e+1','number']],
 ['negative zero precision',`let calls=0;const digits={valueOf(){calls++;return 2}};await 0;return [(-0).toPrecision(digits),calls]`,['0.0',1]],
 ['nonfinite still converts',`let calls=0;const digits={valueOf(){calls++;return 101}};await 0;return [Infinity.toExponential(digits),calls]`,['Infinity',1]],
 ['toFixed range before nonfinite',`let calls=0;const digits={valueOf(){calls++;return 101}};await 0;try{Infinity.toFixed(digits)}catch(e){return [e.name,calls]}`,['RangeError',1]],
 ['conversion throw identity',`const marker={};const digits={valueOf(){throw marker}};await 0;try{(1).toPrecision(digits)}catch(e){return e===marker}`,true],
 ['symbol radix conversion',`let calls=0;const radix={valueOf(){calls++;return Symbol()}};await 0;try{(7n).toString(radix)}catch(e){return [e.name,calls]}`,['TypeError',1]],
 ['bigint radix conversion',`const radix={valueOf(){return 10n}};await 0;try{(7n).toString(radix)}catch(e){return e.name}`,'TypeError'],
 ['bigint fractional radix',`await 0;return (-15n).toString(2.9)`,'-1111'],
 ['bigint omitted radix',`await 0;return (123456789n).toString()`,'123456789'],
 ['bigint invalid radix',`let calls=0;const radix={valueOf(){calls++;return NaN}};await 0;try{(15n).toString(radix)}catch(e){return [e.name,calls]}`,['RangeError',1]],
 ['receiver before conversion',`let calls=0;const radix={valueOf(){calls++;return 2}};await 0;try{BigInt.prototype.toString.call(7,radix)}catch(e){return [e.name,calls]}`,['TypeError',0]],
 ['indirect boxed number',`const format=Number.prototype.toFixed.bind(Object(1.25));let calls=0;await 0;return [Reflect.apply(format,null,[{valueOf(){calls++;return 2}}]),calls]`,['1.25',1]]
] as const)('retains numeric formatting %s',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('independently restores BigInt formatting after radix conversion',async()=>{
 const source=`let calls=0;const radix={valueOf(){calls++;return 16}};await 0;return [(255n).toString(radix),calls]`,initial=run(source),expected={ok:true,returnValue:['ff',1]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='BigInt.toString'&&heap[f.state.id].entries.index===1);
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No BigInt formatting checkpoint');
});
