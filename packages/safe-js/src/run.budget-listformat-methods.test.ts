import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['format','formatToParts'])('retains ListFormat.%s iteration across checkpoints',async method=>{
 const source=`let log='';const f=new Intl.ListFormat('en'),items={ [Symbol.iterator](){log+='i';let n=0;return {next(){log+='n';return n++===0?{get done(){log+='d';return false},get value(){log+='v';return 'a'}}:{done:true}}}}};await 0;return [f.${method}(items),log]`,initial=run(source),expected={ok:true,returnValue:[method==='format'?'a':[{type:'element',value:'a'}],'indvn']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<120;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['empty and omitted inputs',`const f=new Intl.ListFormat('en');await 0;return [f.format(),f.format([]),f.formatToParts()]`,['','',[]]],
 ['string iterator',`const f=new Intl.ListFormat('en');await 0;return f.format('a🌟')`,'a and 🌟'],
 ['long input cost',`const f=new Intl.ListFormat('en'),value='a'.repeat(96);await 0;return f.format([value])`,'a'.repeat(96)],
 ['captured next method',`let log='';const f=new Intl.ListFormat('en'),iterator={n:0,get next(){log+='g';return function(){log+='n';Object.defineProperty(this,'next',{value(){throw 'repeat'}});return this.n++?{done:true}:{value:'a'}}}},items={[Symbol.iterator](){return iterator}};await 0;return [f.format(items),log]`,['a','gnn']],
 ['saved value getter',`let calls=0,n=0;const f=new Intl.ListFormat('en'),result={get value(){calls++;Object.defineProperty(this,'value',{value:'changed'});return 'a'}},items={[Symbol.iterator](){return {next(){return n++?{done:true}:result}}}};await 0;return [f.format(items),calls]`,['a',1]],
 ['generator finally',`let calls=0;const f=new Intl.ListFormat('en');function* items(){try{yield 'a';yield 'b'}finally{calls++}}await 0;return [f.format(items()),calls]`,['a and b',1]],
 ['close getter and method once',`let log='';const f=new Intl.ListFormat('en'),items={[Symbol.iterator](){return {next(){return {value:7}},get return(){log+='g';return function(){log+='r';throw 'ignored'}}}}};await 0;try{f.format(items)}catch(e){return [e.name,log]}`,['TypeError','gr']],
 ['noncallable return',`const f=new Intl.ListFormat('en'),items={[Symbol.iterator](){return {next(){return {value:7}},return:3}}};await 0;try{f.format(items)}catch(e){return e.name}`,'TypeError'],
 ['next abrupt identity without close',`let calls=0;const marker={},f=new Intl.ListFormat('en'),items={[Symbol.iterator](){return {next(){throw marker},return(){calls++;return {}}}}};await 0;try{f.format(items)}catch(e){return [e===marker,calls]}`,[true,0]],
 ['value abrupt identity without close',`let calls=0;const marker={},f=new Intl.ListFormat('en'),items={[Symbol.iterator](){return {next(){return {get value(){throw marker}}},return(){calls++;return {}}}}};await 0;try{f.format(items)}catch(e){return [e===marker,calls]}`,[true,0]],
 ['receiver checked before iteration',`let calls=0;const items={[Symbol.iterator](){calls++}};await 0;try{Intl.ListFormat.prototype.format.call({},items)}catch(e){return [e.name,calls]}`,['TypeError',0]],
 ['indirect parts call',`const f=new Intl.ListFormat('en');await 0;return Reflect.apply(f.formatToParts,f,[['a','b']])`,[{type:'element',value:'a'},{type:'literal',value:' and '},{type:'element',value:'b'}]]
] as const)('retains ListFormat %s',async(_name,source,returnValue)=>{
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

it.each(['cost','close'])('independently restores ListFormat %s',async phase=>{
 const source=`let calls=0;const f=new Intl.ListFormat('en'),items={[Symbol.iterator](){let n=0;return {next(){calls++;return {value:n++?'bad'.length:'abcdef'}},return(){calls++;return {}}}}};await 0;try{f.format(items)}catch(e){return [e.name,calls]}`,initial=run(source),expected={ok:true,returnValue:['TypeError',3]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<140;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(f=>f.kind==='reflection-frame'&&f.operation==='Intl.ListFormat.format'&&heap[f.state.id].entries.phase===phase);
  if(frame===undefined)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error(`No ListFormat ${phase} checkpoint`);
});

it('continues from ListFormat construction into formatting without replay',async()=>{
 const source=`let calls=0;const f=new Intl.ListFormat('en',{type:{toString(){calls++;return 'disjunction'}}});function* items(){calls++;yield 'a';calls++;yield 'b'}return [f.format(items()),calls]`,expected={ok:true,returnValue:['a or b',3]};
 expect(await run(source)).toMatchObject(expected);
 let snapshot:RunSnapshot|undefined,result;
 for(let slice=0;slice<160;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:4})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
