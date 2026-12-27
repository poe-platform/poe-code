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

it.each(['zip','zipKeyed'])("retains %s next and result getter progress across successive restores",async method=>{
  const source=`let count=0;const input={next(){if(count++)return {done:true};mark(1);return {get done(){delete this.done;mark(2);return false},get value(){delete this.value;mark(3);return 7}}}};
    return Iterator.${method}(${method==='zip'?'[input,[8]]':'{a:input,b:[8]}'}).toArray()`;
  const expected=method==='zip'?[[7,8]]:[{a:7,b:8}];
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=3;step++)snapshot=await checkpoint(source,expected,step,snapshot);
});

it.each(['zip','zipKeyed'].flatMap(method=>['shortest','longest','strict'].map(mode=>({method,mode}))))(
  "retains $method $mode row progress and exhausted cursors",async({method,mode})=>{
    const source=`let first=0,second=0;const a={next(){first++;mark(first*2-1);return {done:first>1,value:7}}};
      const b={next(){second++;mark(second*2);return {done:second>2,value:8}},return(){mark(5);return {}}};
      const helper=Iterator.${method}(${method==='zip'?'[a,b]':'{a,b}'},{mode:"${mode}",padding:${method==='zip'?'[0,1]':'{a:0,b:1}'}});
      try{return helper.toArray()}catch(e){return e.name}`;
    const expected=mode==='strict'?'TypeError':method==='zip'?(mode==='shortest'?[[7,8]]:[[7,8],[0,8]]):(mode==='shortest'?[{a:7,b:8}]:[{a:7,b:8},{a:0,b:8}]);
    let snapshot:RunSnapshot|undefined;
    // The second input is not stepped once the shortest input finishes.
    for(const step of mode==='longest'?[1,2,3,4,6]:mode==='strict'?[1,2,3,4,5]:[1,2,3,5])snapshot=await checkpoint(source,expected,step,snapshot);
  }
);

it.each(['zip','zipKeyed'])("retains %s cleanup in reverse order and the first throw",async method=>{
  const source=`const reason={};const log=[];const a={next(){return {value:7}},get return(){delete this.return;mark(3);return function(){mark(4);log.push("a");throw "ignored"}}};
    const b={next(){return {value:8}},get return(){delete this.return;mark(1);return function(){mark(2);log.push("b");throw reason}}};
    const helper=Iterator.${method}(${method==='zip'?'[a,b]':'{a,b}'});helper.next();try{helper.return()}catch(e){return [e===reason,log,helper.next().done]}`;
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=4;step++)snapshot=await checkpoint(source,[true,['b','a'],true],step,snapshot);
});

it.each(['zip','zipKeyed'])("retains %s return before starting and permits completed reentry",async method=>{
  const source=`let helper;const log=[];const input={next(){throw "next"},return(){mark(1);log.push(helper.next().done);return {}}};
    helper=Iterator.${method}(${method==='zip'?'[input]':'{a:input}'});return [helper.return().done,log]`;
  const snapshot=await checkpoint(source,[true,[true]],1);
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated return')}}})).toMatchObject({ok:true,returnValue:[true,[true]]});
});

it.each(['zip','zipKeyed'].flatMap(method=>['next','done','value'].map(phase=>({method,phase}))))(
  "retains $method abrupt $phase completion while closing the other inputs",async({method,phase})=>{
    const source=`const log=[];const fail=()=>{mark(1);throw undefined};
      const a={next(){return {value:7}},return(){mark(3);log.push("a");throw "ignored-a"}};
      const b={next(){${phase==='next'?'return fail()':'return {get done(){'+(phase==='done'?'return fail()':'return false')+'},get value(){return fail()}}'}},return(){throw "closed failed input"}};
      const c={next(){return {value:9}},return(){mark(2);log.push("c");throw "ignored-c"}};
      const helper=Iterator.${method}(${method==='zip'?'[a,b,c]':'{a,b,c}'});try{helper.next()}catch(e){return [e===undefined,log,helper.next().done]}`;
    let snapshot:RunSnapshot|undefined;
    for(let step=1;step<=3;step++)snapshot=await checkpoint(source,[true,['c','a'],true],step,snapshot);
  }
);

it.each(['zip','zipKeyed'])("keeps %s yielded records in the creator realm and completed records in the caller realm",async method=>{
  const owner=(await run(`return [Iterator.${method},Object.prototype,Array.prototype]`)).returnValue;
  const caller=(await run('return [Iterator.concat([]).next,Object.getPrototypeOf,Object.prototype]')).returnValue;
  const input=(await run(`return ${method==='zip'?'[[7]]':'{a:[7]}'}`)).returnValue;
  if(!Array.isArray(owner)||!Array.isArray(caller)||!isSandboxClosure(owner[0])||!isSandboxClosure(caller[0])||!isSandboxClosure(caller[1]))throw new Error('Expected SDK exports');
  const context={stack:[],thisValue:undefined};
  const helper=await owner[0].call([input],context);
  const yielded=await caller[0].call([],{...context,thisValue:helper});
  const completed=await caller[0].call([],{...context,thisValue:helper});
  expect(await caller[1].call([yielded],context)).toBe(owner[1]);
  expect(await caller[1].call([(yielded as {value:import('./interp/values.js').SandboxValue}).value],context)).toBe(method==='zip'?owner[2]:null);
  expect(await caller[1].call([completed],context)).toBe(caller[2]);
});
