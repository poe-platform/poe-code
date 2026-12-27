import {expect,it} from "vitest";
import {declareHostOperation,dump,run,type RunSnapshot} from "./index.js";
import {isSandboxClosure} from "./interp/values.js";

async function checkpoint(source:string,expected:unknown,step:number,snapshot?:RunSnapshot):Promise<RunSnapshot>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((index:number)=>{
    if(index<step)throw new Error("Repeated completed helper work");
    if(index===step)entered.resolve();
  },"re-issue")}});
  await Promise.race([entered.promise,execution.then(result=>{throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`)})]);
  try{await execution.pause();return JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
}

it("retains concat input getters, opening, and iterator results across successive restores",async()=>{
  const source=`let count=0;const empty={get [Symbol.iterator](){delete this[Symbol.iterator];mark(1);return function(){mark(3);return {next(){mark(4);return {done:true}}}}}};
    const input={get [Symbol.iterator](){delete this[Symbol.iterator];mark(2);return function(){mark(5);return {get next(){delete this.next;mark(6);return function(){
      if(count++)return {done:true};mark(7);return {get done(){delete this.done;mark(8);return false},get value(){delete this.value;mark(9);return 7}}}}}}}};
    return Iterator.concat(empty,input).toArray()`;
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=9;step++)snapshot=await checkpoint(source,[7],step,snapshot);
});

it.each(['normal','throw'])("retains concat return getter and call (%s)",async outcome=>{
  const source=`const reason={};const log=[];const input={[Symbol.iterator](){return {next(){return {value:7}},get return(){delete this.return;mark(1);return function(){mark(2);log.push("closed");${outcome==='throw'?'throw reason':'return {}'}}}}}};
    const unused={[Symbol.iterator](){throw "opened unused input"}};const helper=Iterator.concat(input,unused);helper.next();
    let failed=false;try{helper.return()}catch(e){failed=e===reason}return [failed,log,helper.next().done]`;
  const expected=[outcome==='throw',['closed'],true];
  let snapshot=await checkpoint(source,expected,1);
  snapshot=await checkpoint(source,expected,2,snapshot);
});

it.each(['open','next-get','next','done','value'])("retains abrupt concat %s without closing an input",async phase=>{
  const source=`const reason={};let closes=0;const fail=()=>{mark(1);throw reason};
    const input={[Symbol.iterator](){${phase==='open'?'return fail();':''}return {get next(){${phase==='next-get'?'return fail();':''}return function(){${phase==='next'?'return fail();':''}
      return {get done(){${phase==='done'?'return fail();':'return false;'}},get value(){return fail()}}}},return(){closes++;return {}}}}};
    const helper=Iterator.concat(input);try{helper.next()}catch(e){return [e===reason,closes,helper.next().done]}`;
  const snapshot=await checkpoint(source,[true,0,true],1);
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated iterator failure')}}})).toMatchObject({ok:true,returnValue:[true,0,true]});
});

it("keeps concat executing through restored iterator opening",async()=>{
  const source=`let helper;const log=[];const input={[Symbol.iterator](){mark(1);for(const operation of ["next","return"]){try{helper[operation]()}catch(e){log.push(e.name)}}return [7].values()}};
    helper=Iterator.concat(input);return [helper.next().value,log]`;
  const snapshot=await checkpoint(source,[7,['TypeError','TypeError']],1);
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated open')}}})).toMatchObject({ok:true,returnValue:[7,['TypeError','TypeError']]});
});

it("does not open any input when concat returns before starting",async()=>{
  expect(await run('const input={[Symbol.iterator](){throw "opened"}};const helper=Iterator.concat(input);return [helper.return().done,helper.next().done]')).toMatchObject({ok:true,returnValue:[true,true]});
});

it("uses concat creation realm for yielded records and caller realm for completion",async()=>{
  const owner=(await run('return [Iterator.concat,Object.prototype]')).returnValue;
  const caller=(await run('return [[].values().map(x=>x).next,Object.getPrototypeOf,Object.prototype]')).returnValue;
  const input=(await run('return [7]')).returnValue;
  if(!Array.isArray(owner)||!Array.isArray(caller)||!isSandboxClosure(owner[0])||!isSandboxClosure(caller[0])||!isSandboxClosure(caller[1]))throw new Error('Expected SDK exports');
  const context={stack:[],thisValue:undefined};
  const helper=await owner[0].call([input],context);
  const yielded=await caller[0].call([],{...context,thisValue:helper});
  const completed=await caller[0].call([],{...context,thisValue:helper});
  expect(await caller[1].call([yielded],context)).toBe(owner[1]);
  expect(await caller[1].call([completed],context)).toBe(caller[2]);
});

it.each(['undefined','17','null'])("restores concat called with an ignored receiver %s",async receiver=>{
  const source=`const input={get [Symbol.iterator](){delete this[Symbol.iterator];mark(1);return function(){return [7].values()}}};
    return Reflect.apply(Iterator.concat,${receiver},[input]).toArray()`;
  const snapshot=await checkpoint(source,[7],1);
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated input getter')}}})).toMatchObject({ok:true,returnValue:[7]});
});

it("preserves an input getter throwing undefined without opening earlier inputs",async()=>{
  const source=`let opened=0;const first={[Symbol.iterator](){opened++;return [1].values()}};
    const second={get [Symbol.iterator](){mark(1);throw undefined}};
    try{Iterator.concat(first,second)}catch(e){return [e===undefined,opened]}`;
  const snapshot=await checkpoint(source,[true,0],1);
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated getter')}}})).toMatchObject({ok:true,returnValue:[true,0]});
});
