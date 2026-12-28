import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it('rejects malformed saved BigInt truncation values before executing',async()=>{
 const source=`await 0;return BigInt.asIntN(8,'255').toString()`,initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));await initial;
 for(let slice=0;slice<80;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='BigInt.asIntN'&&heap[f.state.id].entries.phase==='truncate');
  if(frame===undefined)continue;
  for(const value of [123,'0xff','', '255']){
   const changed=structuredClone(snapshot),state=(changed.heap as Record<string,any>)[frame.state.id].entries;
   state.value=value==='255'?{kind:'bigint',value,extra:1}:{kind:'bigint',value};
   await expect(run(source,{snapshot:changed})).rejects.toMatchObject({name:'SnapshotValidationError'});
  }
  return;
 }
 throw new Error('No BigInt truncation checkpoint');
});

it.each(['cost','truncate'])('independently restores BigInt width %s progress',async phase=>{
 const source=`let log='';const width={valueOf(){log+='w';return 8}},input={valueOf(){log+='v';return '255'}};await 0;return [BigInt.asIntN(width,input).toString(),log]`,initial=run(source),expected={ok:true,returnValue:['-1','wv']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='BigInt.asIntN'&&heap[f.state.id].entries.phase===phase&&heap[f.state.id].entries.index===1);
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error(`No BigInt width ${phase} checkpoint`);
});

it.each(['asIntN','asUintN'])('retains BigInt.%s conversion across one-step checkpoints',async method=>{
 const source=`let log='';const width={valueOf(){log+='w';return 8}},input={valueOf(){log+='v';return '-1'}};await 0;return [BigInt.${method}(width,input).toString(),log]`,initial=run(source),expected={ok:true,returnValue:[method==='asIntN'?'-1':'255','wv']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<140;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['long string cost',`await 0;return BigInt.asIntN(8,'0'.repeat(128)+'255').toString()`,'-1'],
 ['large bigint cost',`const value=1n<<1024n;await 0;return BigInt.asUintN(8,value).toString()`,'0'],
 ['boolean input cost',`await 0;return BigInt.asIntN(8,true).toString()`,'1'],
 ['replaced width getter',`let log='';const width={get [Symbol.toPrimitive](){log+='g';Object.defineProperty(this,Symbol.toPrimitive,{value(){throw 'repeat'}});return function(hint){log+=hint;return 8}}};await 0;return [BigInt.asIntN(width,255n).toString(),log]`,['-1','gnumber']],
 ['input fallback',`let log='';const input={valueOf(){log+='v';return {}},toString(){log+='s';return '255'}};await 0;return [BigInt.asIntN(8,input).toString(),log]`,['-1','vs']],
 ['input mutates width',`let log='';const width={valueOf(){log+='w';return 8}},input={valueOf(){log+='v';width.valueOf=()=>{throw 'repeat'};return 255n}};await 0;return [BigInt.asIntN(width,input).toString(),log]`,['-1','wv']],
 ['width rejects before input',`let calls=0;await 0;try{BigInt.asIntN(-1,{valueOf(){calls++;return 1n}})}catch(e){return [e.name,calls]}`,['RangeError',0]],
 ['bigint width rejects before input',`let calls=0;await 0;try{BigInt.asIntN(1n,{valueOf(){calls++;return 1n}})}catch(e){return [e.name,calls]}`,['TypeError',0]],
 ['zero width still converts input',`let calls=0;await 0;try{BigInt.asIntN(0,{valueOf(){calls++;return 1}})}catch(e){return [e.name,calls]}`,['TypeError',1]],
 ['invalid input syntax',`await 0;try{BigInt.asIntN(8,'1.5')}catch(e){return e.name}`,'SyntaxError'],
 ['abrupt input identity',`const marker={};await 0;try{BigInt.asIntN(8,{valueOf(){throw marker}})}catch(e){return e===marker}`,true],
 ['oversized signed width',`await 0;return BigInt.asIntN(Number.MAX_SAFE_INTEGER,-3n).toString()`,'-3'],
 ['oversized unsigned width',`await 0;return BigInt.asUintN(Number.MAX_SAFE_INTEGER,3n).toString()`,'3'],
 ['detached method',`const method=BigInt.asUintN;await 0;return Reflect.apply(method,null,[8,-1n]).toString()`,'255']
] as const)('retains BigInt width %s',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:16})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['-0','-0.5','NaN','undefined'])('retains zero width from %s across input conversion',async width=>{
 const source=`let calls=0;await 0;return [BigInt.asUintN(${width},{valueOf(){calls++;return 9n}}).toString(),calls]`,initial=run(source),expected={ok:true,returnValue:['0',1]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<80;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
