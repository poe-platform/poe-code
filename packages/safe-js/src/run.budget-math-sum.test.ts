import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([1,2])('retains Math.sumPrecise iteration across %s-step checkpoints',async maxSteps=>{
 const source=`let log='';const values=[1e16,1,-1e16];const input={[Symbol.iterator](){let i=0;return {next(){log+=i;return i<values.length?{value:values[i++],done:false}:{done:true}}}}};await 0;return [Math.sumPrecise(input),log]`,initial=run(source),expected={ok:true,returnValue:[1,'0123']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['property order',`let log='',i=0;const input={get [Symbol.iterator](){log+='i';return function(){log+='a';return {get next(){log+='n';return function(){log+='s';return {get done(){log+='d';return i++===1},get value(){log+='v';return 3}}}}}}}};await 0;return [Math.sumPrecise(input),log]`,[3,'iansdvsd']],
 ['closing getter and method',`let log='';const input={[Symbol.iterator](){return {next(){log+='n';return {value:'bad',done:false}},get return(){log+='r';return function(){log+='c';throw 'ignored'}}}}};await 0;try{Math.sumPrecise(input)}catch(e){return [e.name,log]}`,['TypeError','nrc']],
 ['throwing close getter',`let log='';const input={[Symbol.iterator](){return {next(){return {value:null,done:false}},get return(){log+='r';throw 'ignored'}}}};await 0;try{Math.sumPrecise(input)}catch(e){return [e.name,log]}`,['TypeError','r']],
 ['generator finally',`let log='';function* input(){try{log+='a';yield 2;log+='b';yield {};log+='wrong'}finally{log+='c'}}await 0;try{Math.sumPrecise(input())}catch(e){return [e.name,log]}`,['TypeError','abc']],
 ['abrupt value getter',`const marker={};let log='';const input={[Symbol.iterator](){return {next(){return {done:false,get value(){log+='v';throw marker}}},return(){log+='wrong';return {done:true}}}}};await 0;try{Math.sumPrecise(input)}catch(e){return [e===marker,log]}`,[true,'v']],
 ['nested sum',`let log='';const input={[Symbol.iterator](){let i=0;return {next(){log+='n';return i++?{done:true}:{done:false,value:Math.sumPrecise([1e20,0.1,-1e20])}}}}};await 0;return [Math.sumPrecise(input),log]`,[0.1,'nn']],
 ['special values and negative zero',`await 0;return [Number.isNaN(Math.sumPrecise([Infinity,-Infinity])),Math.sumPrecise([Infinity,1])===Infinity,Object.is(Math.sumPrecise([-0,-0]),-0),Object.is(Math.sumPrecise([0,-0]),0)]`,[true,true,true,true]],
 ['continues after NaN',`let log='';function* input(){try{yield NaN;log+='a';yield Infinity;log+='b';yield null}finally{log+='c'}}await 0;try{Math.sumPrecise(input())}catch(e){return [e.name,log]}`,['TypeError','abc']],
 ['Map values iterator',`await 0;return Math.sumPrecise(new Map([['a',1e20],['b',0.1],['c',-1e20]]).values())`,0.1],
 ['Set iterator',`await 0;return Math.sumPrecise(new Set([1e20,0.1,-1e20]))`,0.1],
 ['subnormal residual',`await 0;return Math.sumPrecise([1,Number.MIN_VALUE,-1])===Number.MIN_VALUE`,true],
 ['rounding ties',`await 0;return [Math.sumPrecise([1,2**-53]),Math.sumPrecise([1,2**-53,Number.MIN_VALUE])]`,[1,1+Number.EPSILON]]
] as const)('retains Math.sumPrecise %s',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<220;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('independently restores a partially accumulated sum',async()=>{
 const source=`let log='';function* values(){log+='a';yield 1e20;log+='b';yield 0.1;log+='c';yield -1e20}await 0;return [Math.sumPrecise(values()),log]`,expected={ok:true,returnValue:[0.1,'abc']},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  if(!Object.values(heap).some(f=>f.kind==='reflection-frame'&&f.operation==='Math.sumPrecise'&&heap[f.state.id].entries.count===2))continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No partial sum checkpoint');
});
