import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
 ['abs',`Math.abs(a)`,3],['pow',`Math.pow(a,b)` ,9],['max',`Math.max(a,b)`,2]
] as const)('retains Math.%s argument coercion',async(_name,expression,returnValue)=>{
 const source=`let log='';const a={valueOf(){log+='a';return -3}},b={valueOf(){log+='b';return 2}};await 0;return [${expression},log]`,initial=run(source),expected={ok:true,returnValue:[returnValue,_name==='abs'?'a':'ab']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['remaining variadic arguments',`let log='';const a={valueOf(){log+='a';return NaN}},b={valueOf(){log+='b';return 3}};await 0;return [Number.isNaN(Math.max(a,b)),log]`,[true,'ab']],
 ['hypot with Infinity',`let log='';const a={valueOf(){log+='a';return Infinity}},b={valueOf(){log+='b';return NaN}};await 0;return [Math.hypot(a,b)===Infinity,log]`,[true,'ab']],
 ['extra unary argument',`let log='';const a={valueOf(){log+='a';return -3}},b={valueOf(){throw 'unexpected'}};await 0;return [Math.abs(a,b),log]`,[3,'a']],
 ['binary conversion',`let log='';const a={valueOf(){log+='a';return -1}},b={valueOf(){log+='b';return 2}};await 0;return [Math.imul(a,b),log]`,[-2,'ab']],
 ['fallback conversion',`let log='';const a={valueOf(){log+='v';return {}},toString(){log+='s';return '1.5'}};await 0;return [Math.f16round(a),log]`,[1.5,'vs']],
 ['signed zero',`const a={valueOf(){return -0}};await 0;return [Object.is(Math.sign(a),-0),Object.is(Math.min(0,a),-0)]`,[true,true]],
 ['abrupt conversion',`const marker={};let calls=0;const a={valueOf(){calls++;throw marker}},b={valueOf(){calls+=10;return 1}};await 0;try{Math.pow(a,b)}catch(e){return [e===marker,calls]}`,[true,1]],
 ['BigInt rejection',`await 0;try{Math.abs(1n)}catch(e){return e instanceof TypeError}`,true],
 ['Symbol rejection',`await 0;try{Math.abs(Symbol())}catch(e){return e instanceof TypeError}`,true],
 ['replaced getter',`let calls=0;const a={get valueOf(){calls++;Object.defineProperty(this,'valueOf',{value(){throw 'repeated'}});return function(){calls++;return 7}}};await 0;return [Math.max(a,3),calls]`,[7,2]]
] as const)('retains Math %s',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('independently restores Math conversion after an earlier argument',async()=>{
 const source=`let calls=0;const a={valueOf(){calls++;return 7}},b={valueOf(){calls++;return 3}};await 0;return [Math.max(a,b),calls]`,expected={ok:true,returnValue:[7,2]},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  if(!Object.values(heap).some(f=>f.kind==='reflection-frame'&&f.operation==='Math.max'&&f.call!==undefined&&heap[heap[f.state.id].entries.numbers.id].items.length===1))continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No Math second-argument checkpoint');
});
