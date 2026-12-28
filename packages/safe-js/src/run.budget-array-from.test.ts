import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ['derived Array iterable',`class C extends Array{}const a=Array.from.call(C,[7]);return [a instanceof C,a.length,a[0]];`,[true,1,7]],
  ['derived Array array-like',`class C extends Array{}const a=Array.from.call(C,{length:1,0:7});return [a instanceof C,a.length,a[0]];`,[true,1,7]],
  ['nonconstructor receiver',`const from=Array.from;return from({length:1,0:7});`,[7]],
  ['non-callable next',`let calls=0;try{Array.from({[Symbol.iterator](){calls++;return {next:42}}})}catch(e){return [calls,e.name]}`,[1,'TypeError']],
  ['generator close and abrupt identity',`let log='',reason={};function* input(){try{yield 1}finally{log+='f'}}try{Array.from(input(),()=>{throw reason})}catch(e){return [log,e===reason]}`,['f',true]],
  ['constructor ordering',`let log='';function C(){log+='c'}const items={get [Symbol.iterator](){log+='i';return function(){log+='f';return [7][Symbol.iterator]()}}};const a=Array.from.call(C,items);return [log,a[0],a.length];`,['icf',7,1]],
  ['array-like construction',`let log='';function C(n){log+='c'+n}const a=Array.from.call(C,{get length(){log+='l';return {valueOf(){log+='v';return 1}}},get 0(){log+='g';return 7}},function(v){log+='m'+this.x;return v},{x:2});return [log,a[0],a.length];`,['lvc1gm2',7,1]],
  ['mapper failure closes',`let log='';const it={next(){log+='n';return {value:7}},get return(){log+='g';return function(){log+='r';throw 2}}};try{Array.from({[Symbol.iterator](){return it}},()=>{log+='m';throw 1})}catch(e){return [log,e]}`,['nmgr',1]],
  ['next failure does not close',`let log='';const it={next(){log+='n';throw 1},return(){log+='r';return {}}};try{Array.from({[Symbol.iterator](){return it}})}catch(e){return [log,e]}`,['n',1]],
  ['done failure does not close',`let log='';const it={next(){log+='n';return {get done(){log+='d';throw 1}}},return(){log+='r';return {}}};try{Array.from({[Symbol.iterator](){return it}})}catch(e){return [log,e]}`,['nd',1]],
  ['value failure does not close',`let log='';const it={next(){log+='n';return {get value(){log+='v';throw 1}}},return(){log+='r';return {}}};try{Array.from({[Symbol.iterator](){return it}})}catch(e){return [log,e]}`,['nv',1]],
  ['definition failure closes',`let log='';function C(){return new Proxy({}, {defineProperty(){log+='d';throw 1}})}const it={next(){log+='n';return {value:7}},return(){log+='r';return {}}};try{Array.from.call(C,{[Symbol.iterator](){return it}})}catch(e){return [log,e]}`,['ndr',1]],
  ['typed result conversion and length',`let log='',a=new BigInt64Array(1);function C(){return a}try{Array.from.call(C,[{valueOf(){log+='v';return '12345'}}])}catch(e){log+=e.name}return [log,a[0]===12345n];`,['vTypeError',true]],
  ['length setter runs once',`let log='';function C(){Object.defineProperty(this,'length',{set(n){log+='l'+n}})}const a=Array.from.call(C,[7]);return [log,a[0]];`,['l1',7]],
  ['string code points',`return Array.from('a😀');`,['a','😀']],
  ['null iterator array-like',`return Array.from({[Symbol.iterator]:null,length:1,0:7});`,[7]],
  ['typed-array input',`return Array.from(new Uint8Array([7]));`,[7]],
  ['array-like mapping',`let log='';const a=Array.from({get length(){log+='l';return 1},get 0(){log+='g';return 7}},v=>{log+='m';return v});return [log,a];`,['lgm',[7]]],
  ['custom iterable',`let log='';function* input(){log+='a';yield 7;log+='b'}const a=Array.from(input(),v=>{log+='m';return v});return [log,a];`,['amb',[7]]]
] as const)('retains Array.from %s across one-step checkpoints',async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<180;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});

it('restores the same Array.from cleanup twice without repeating its return getter',async()=>{
  const source=`let log='';const reason={};const it={next(){return {value:7}},get return(){log+='g';return function(){log+='r';return {}}}};try{Array.from({[Symbol.iterator](){return it}},()=>{throw reason})}catch(e){return [log,e===reason]}`;
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<140;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Array.from'&&heap[node.state?.id]?.entries.phase==='close');
    if(frame===undefined)continue;
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:['gr',true]});
    return;
  }
  throw new Error('No Array.from cleanup checkpoint');
});
