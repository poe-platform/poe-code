import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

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

it.each(['map','filter','take','drop','flatMap'])("retains %s acquisition, next and result getter calls",async method=>{
  const arg=method==='take'?'1':method==='drop'?'0':method==='flatMap'?'x=>[x]':'x=>x';
  const source=`let done=false;const iterator={get next(){delete this.next;mark(1);return function(){
    if(done)return {done:true};done=true;mark(2);return {get done(){delete this.done;mark(3);return false},get value(){delete this.value;mark(4);return 7}}}}};
    return Iterator.prototype.${method}.call(iterator,${arg}).toArray()`;
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=4;step++)snapshot=await checkpoint(source,[7],step,snapshot);
});

it.each(['map','filter','flatMap'])("retains %s callback arguments, index and completed iterations",async method=>{
  const source=`const log=[];return [[1,2].values().${method}((value,index)=>{log.push([value,index]);mark(value);return ${method==='map'?'value*2':method==='filter'?'value===2':'[value,value*2]'}}).toArray(),log]`;
  const expected=[method==='map'?[2,4]:method==='filter'?[2]:[1,2,2,4],[[1,0],[2,1]]];
  let snapshot=await checkpoint(source,expected,1);
  snapshot=await checkpoint(source,expected,2,snapshot);
});

it.each(['map','filter','flatMap'])("keeps %s callback failure while closing across restore",async method=>{
  const source=`const reason={};const log=[];const iterator={next(){return {value:7}},get return(){delete this.return;mark(2);return function(){mark(3);log.push("closed");throw "ignored"}}};
    const helper=Iterator.prototype.${method}.call(iterator,()=>{mark(1);throw reason});try{helper.next()}catch(e){return [e===reason,log,helper.next().done]}`;
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=3;step++)snapshot=await checkpoint(source,[true,['closed'],true],step,snapshot);
});

it.each(['take','drop'])("retains %s limit coercion and cached getters",async method=>{
  const source=`const limit={get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark(1);return function(hint){mark(2);if(hint!=="number")throw hint;return ${method==='take'?1:0}}}};
    return [7].values().${method}(limit).toArray()`;
  let snapshot=await checkpoint(source,[7],1);
  snapshot=await checkpoint(source,[7],2,snapshot);
});

it("does not decrement a restored drop limit twice or read a skipped value",async()=>{
  const source=`let count=0;const iterator={next(){const index=++count;if(index===1){mark(1);return {done:false,get value(){throw "skipped value"}}}return {done:index===3,value:index}}};
    return Iterator.prototype.drop.call(iterator,1).toArray()`;
  const snapshot=await checkpoint(source,[2],1);
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated skipped next')}}})).toMatchObject({ok:true,returnValue:[2]});
});

it("retains flatMap inner iterator acquisition and result calls",async()=>{
  const source=`let done=false;const inner={get next(){delete this.next;mark(4);return function(){if(done)return {done:true};done=true;mark(5);
    return {get done(){delete this.done;mark(6);return false},get value(){delete this.value;mark(7);return 7}}}}};
    const mapped={get [Symbol.iterator](){delete this[Symbol.iterator];mark(2);return function(){mark(3);return inner}}};
    return [1].values().flatMap(()=>{mark(1);return mapped}).toArray()`;
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=7;step++)snapshot=await checkpoint(source,[7],step,snapshot);
});

it("retains flatMap inner and outer return calls and the first failure",async()=>{
  const source=`const reason={};const log=[];const outer={next(){return {value:1}},get return(){delete this.return;mark(3);return function(){mark(4);log.push("outer");throw "ignored"}}};
    const inner={next(){return {value:7}},get return(){delete this.return;mark(1);return function(){mark(2);log.push("inner");throw reason}}};
    const helper=Iterator.prototype.flatMap.call(outer,()=>inner);helper.next();try{helper.return()}catch(e){return [e===reason,log,helper.next().done]}`;
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=4;step++)snapshot=await checkpoint(source,[true,['inner','outer'],true],step,snapshot);
});

it.each(['map','filter','take','drop','flatMap'].flatMap(method=>[false,true].map(started=>({method,started}))))(
  "retains $method return before and after the first yield (started=$started)",async({method,started})=>{
    const arg=method==='take'?'1':method==='drop'?'0':method==='flatMap'?'x=>[x]':'x=>x';
    const source=`let helper;const log=[];const iterator={next(){return {value:7}},get return(){delete this.return;mark(1);return function(){mark(2);
      ${started?'try{helper.next()}catch(e){log.push(e.name)}':'log.push(helper.next().done)'};return {}}}};
      helper=Iterator.prototype.${method}.call(iterator,${arg});${started?'helper.next();':''}return [helper.return().done,log,helper.next().done]`;
    const expected=[true,[started?'TypeError':true],true];
    let snapshot=await checkpoint(source,expected,1);
    snapshot=await checkpoint(source,expected,2,snapshot);
  }
);

it("preserves a callback throwing undefined through a suspended close",async()=>{
  const source=`const iterator={next(){return {value:7}},return(){mark(1);throw "ignored"}};const helper=Iterator.prototype.map.call(iterator,()=>{throw undefined});
    try{helper.next()}catch(e){return [e===undefined,helper.next().done]}`;
  const snapshot=await checkpoint(source,[true,true],1);
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error('Repeated close')}}})).toMatchObject({ok:true,returnValue:[true,true]});
});

it("releases skipped result records before calling next again",async()=>{
  const source=`let count=0;const iterator={next(){if(++count===1)return {value:"x".repeat(30000)};if(count===2){mark(1);return {value:7}}return {done:true}}};
    return Iterator.prototype.drop.call(iterator,1).toArray()`;
  const snapshot=await checkpoint(source,[7],1);
  expect(await run(source,{snapshot,budget:new Budget({dataSize:15000}),bindings:{mark:()=>{throw new Error('Repeated next')}}})).toMatchObject({ok:true,returnValue:[7]});
});
