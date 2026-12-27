import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";
import {isSandboxClosure, type SandboxValue} from "./interp/values.js";

it.each([
  ['chunks(2)', [[1,2],[3,4],[5]]],
  ['windows(2)', [[1,2],[2,3],[3,4],[4,5]]],
  ['windows(6)', []],
  ['windows(6,"allow-partial")', [[1,2,3,4,5]]],
  ['chunks(4294967295)', [[1,2,3,4,5]]],
  ['windows(1)', [[1],[2],[3],[4],[5]]]
])("implements Iterator.prototype.%s", async (expression,expected)=>{
  expect(await run(`return [1,2,3,4,5].values().${expression}.toArray()`)).toMatchObject({ok:true,returnValue:expected});
});

it.each(['chunks','windows'])("validates %s before reading next and closes on failure",async method=>{
  const source=`const results=[];
    for(const size of [undefined,null,"2",{},1n,NaN,Infinity,-Infinity,1.5,0,-1,4294967296]){
      const log=[];const iterator={get next(){log.push("next");return ()=>({done:true})},
        get return(){log.push("return");return ()=>{log.push("close");throw "ignored"}}};
      try{Iterator.prototype.${method}.call(iterator,size)}catch(e){results.push([e.name,log])}
    }return results;`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:Array.from({length:12},(_,i)=>[i<9?'TypeError':'RangeError',['return','close']])});
});

it("validates windows undersized without coercion and never reads unused values",async()=>{
  expect(await run(`let closed=0,coerced=0;const iterator={next(){return {done:true,get value(){throw "value"}}},return(){closed++;return {}}};
    try{Iterator.prototype.windows.call(iterator,2,{toString(){coerced++;return "allow-partial"}})}catch(e){if(!(e instanceof TypeError))throw e}
    return [closed,coerced,Iterator.prototype.windows.call(iterator,2,"allow-partial").toArray()]`))
    .toMatchObject({ok:true,returnValue:[1,0,[]]});
});

async function checkpoint(source:string,expected:unknown,step:number,snapshot?:RunSnapshot){
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((index:number)=>{
    if(index<step)throw new Error("Repeated completed iterator work");
    if(index===step)entered.resolve();
  },"re-issue")}});
  await Promise.race([entered.promise,execution.then(result=>{throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`)})]);
  try{await execution.pause();return JSON.parse(await dump(execution)) as RunSnapshot;}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
}

it.each(['chunks','windows'])("retains %s acquisition and next/done/value progress across successive restores",async method=>{
  const source=`let index=0;const iterator={get next(){delete this.next;mark(1);return function(){
    if(index===3)return {done:true};const value=++index;mark(value*3-1);
    return {get done(){delete this.done;mark(value*3);return false},get value(){delete this.value;mark(value*3+1);return value}}}}};
    const helper=Iterator.prototype.${method}.call(iterator,2);return helper.toArray();`;
  const expected=method==='chunks'?[[1,2],[3]]:[[1,2],[2,3]];
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=10;step++)snapshot=await checkpoint(source,expected,step,snapshot);
});

it.each(['chunks','windows'])("retains %s close getter and invocation",async method=>{
  const source=`const log=[];const iterator={next(){return {value:1}},get return(){delete this.return;mark(1);return function(){mark(2);log.push("closed");return {}}}};
    const helper=Iterator.prototype.${method}.call(iterator,1);helper.next();return [helper.return(),log,helper.next()]`;
  const expected=[{value:undefined,done:true},['closed'],{value:undefined,done:true}];
  let snapshot=await checkpoint(source,expected,1);
  snapshot=await checkpoint(source,expected,2,snapshot);
});

it("retains argument failure while closing across restore",async()=>{
  const source=`const iterator={get return(){delete this.return;mark(1);return function(){mark(2);throw "ignored"}}};
    try{Iterator.prototype.chunks.call(iterator,0)}catch(e){return e.name}`;
  let snapshot=await checkpoint(source,'RangeError',1);
  snapshot=await checkpoint(source,'RangeError',2,snapshot);
});

it.each(['chunks','windows'])("allows reentry after %s return closes a never-started helper",async method=>{
  const source=`let helper;const log=[];const iterator={next(){throw "next"},return(){mark(1);log.push(helper.next().done,helper.return().done);return {}}};
    helper=Iterator.prototype.${method}.call(iterator,2);return [helper.return().done,log]`;
  const snapshot=await checkpoint(source,[true,[true,true]],1);
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated return')}}})).toMatchObject({ok:true,returnValue:[true,[true,true]]});
});

it.each(['chunks','windows'])("keeps %s executing while a next callback is restored",async method=>{
  const source=`let helper;const log=[];const iterator={next(){mark(1);for(const op of ["next","return"]){try{helper[op]()}catch(e){log.push(e.name)}}return {value:7}}};
    helper=Iterator.prototype.${method}.call(iterator,1);return [helper.next().value,log]`;
  const snapshot=await checkpoint(source,[[7],['TypeError','TypeError']],1);
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated next')}}})).toMatchObject({ok:true,returnValue:[[7],['TypeError','TypeError']]});
});

it.each(['chunks','windows'])("preserves %s buffers and yielded-array independence",async method=>{
  const source=`const helper=[1,2,3,4,5].values().${method}(2);const first=helper.next().value;first[0]=99;await wait();return [first,helper.toArray()]`;
  const expected=method==='chunks'?[[99,2],[[3,4],[5]]]:[[99,2],[[2,3],[3,4],[4,5]]];
  let finish!:()=>void;
  const original=run(source,{bindings:{wait:declareHostOperation(()=>new Promise<void>(resolve=>{finish=resolve}),'re-issue')}});
  let snapshot;
  try{snapshot=JSON.parse(await dump(original));}finally{finish();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{wait:declareHostOperation(()=>Promise.resolve(),'re-issue')}})).toMatchObject({ok:true,returnValue:expected});
});

it.each(['next','done','value'])("preserves abrupt %s completion without closing the iterator",async phase=>{
  const source=`const reason={};let closes=0;const fail=()=>{mark(1);throw reason};const iterator={next(){${phase==='next'?'return fail()':'return {get done(){'+(phase==='done'?'return fail()':'return false')+'},get value(){return fail()}}'}},return(){closes++;return {}}};
    const helper=Iterator.prototype.chunks.call(iterator,2);try{helper.next()}catch(e){return [e===reason,closes,helper.next().done]}`;
  const snapshot=await checkpoint(source,[true,0,true],1);
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated iterator work')}}})).toMatchObject({ok:true,returnValue:[true,0,true]});
});

it("does not close again after yielding a final partial buffer",async()=>{
  expect(await run(`let closes=0;function* source(){try{yield 1}finally{closes++}}
    const helper=source().chunks(2);const value=helper.next().value;return [value,helper.return().done,closes]`))
    .toMatchObject({ok:true,returnValue:[[1],true,1]});
});

it("bounds accumulated batches without allocating their requested capacity",async()=>{
  expect(await run('return [1].values().chunks(4294967295).next().value',{budget:new Budget({arrayLength:2})})).toMatchObject({ok:true,returnValue:[1]});
  await expect(run('function* source(){yield 1;yield 2;yield 3}return source().chunks(3).next().value',{budget:new Budget({arrayLength:2})})).rejects.toMatchObject({code:'budgetExceeded',budget:'arrayLength'});
});

it.each(['chunks','windows'])("keeps %s arrays in the creating realm when next is borrowed",async method=>{
  const owner=(await run(`return [Iterator.prototype.${method},Array.prototype,Object.prototype]`)).returnValue;
  const caller=(await run('return [Object.getPrototypeOf,([1].values().chunks(1)).next,Object.prototype]')).returnValue;
  const iterator=(await run('return [1].values()')).returnValue;
  if(!Array.isArray(owner)||!Array.isArray(caller)||!isSandboxClosure(owner[0])||!isSandboxClosure(caller[0])||!isSandboxClosure(caller[1]))throw new Error('Expected SDK closures');
  const helper=await owner[0].call([1],{stack:[],thisValue:iterator});
  const result=await caller[1].call([],{stack:[],thisValue:helper}) as {value:SandboxValue};
  // Yield creates its record in the helper's captured execution context (27.8.3.7–8).
  expect(await caller[0].call([result],{stack:[],thisValue:undefined})).toBe(owner[2]);
  expect(await caller[0].call([result.value],{stack:[],thisValue:undefined})).toBe(owner[1]);
  const done=await caller[1].call([],{stack:[],thisValue:helper});
  expect(await caller[0].call([done],{stack:[],thisValue:undefined})).toBe(caller[2]);
});

it.each(['chunks','windows'])("delivers cancellation through a restored %s next call",async method=>{
  const source=`const log=[];const iterator={next(){try{mark(1);log.push("missed")}catch(e){log.push(e.message)}finally{log.push("finally")}return {value:7}}};
    return [Iterator.prototype.${method}.call(iterator,1).next().value,log]`;
  const snapshot=await checkpoint(source,[[7],['missed','finally']],1);
  const controller=new AbortController();controller.abort(new Error('stop'));
  expect(await run(source,{snapshot,signal:controller.signal,bindings:{mark:()=>{throw new Error('Repeated next')}}}))
    .toMatchObject({ok:true,returnValue:[[7],['stop','finally']]});
});

it("rejects a snapshot of an SDK iterator call without a saved caller",async()=>{
  const result=await run('const helper=Iterator.prototype.chunks.call({next(){return {value:7}}},1);return [helper,helper.next]');
  const exported=result.returnValue;
  if(!Array.isArray(exported)||!isSandboxClosure(exported[1]))throw new Error('Expected SDK closure');
  const pending=exported[1].call([],{stack:[],thisValue:exported[0]});
  try{await expect(dump(result)).rejects.toThrow('executing iterator helper');}
  finally{await pending;}
  const snapshot=JSON.parse(await dump(result));
  expect((await run('const helper=Iterator.prototype.chunks.call({next(){return {value:7}}},1);return [helper,helper.next]',{snapshot})).ok).toBe(true);
});

it.each(['chunks','windows'])("keeps %s iterator-step errors in the captured helper realm",async method=>{
  const owner=(await run(`return [Iterator.prototype.${method},TypeError.prototype]`)).returnValue;
  const caller=(await run('return [Object.getPrototypeOf,([1].values().chunks(1)).next]')).returnValue;
  const iterator=(await run('return {next(){return 42}}')).returnValue;
  if(!Array.isArray(owner)||!Array.isArray(caller)||!isSandboxClosure(owner[0])||!isSandboxClosure(caller[0])||!isSandboxClosure(caller[1]))throw new Error('Expected SDK closures');
  const helper=await owner[0].call([1],{stack:[],thisValue:iterator});
  let reason:SandboxValue;
  try{await caller[1].call([],{stack:[],thisValue:helper});throw new Error('Expected iterator failure');}catch(error){reason=error as SandboxValue;}
  expect(await caller[0].call([reason],{stack:[],thisValue:undefined})).toBe(owner[1]);
});
