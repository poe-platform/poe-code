import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name:"Array toString and join", value:'[{toString(){mark();return "x"}},2]', expected:'x,2'},
  {name:"Date primitive conversion", value:'Object.assign(new Date(0),{toString(){mark();return "x"}})', expected:'x'},
  {name:"Object string tag", value:'{get [Symbol.toStringTag](){mark();return "X"}}', expected:'[object X]'},
  {name:"RegExp source", value:'Object.defineProperty(/x/,"source",{get(){mark();return "x"}})', expected:'/x/'}
])("retains native conversion after a guest callback in $name",async({value,expected})=>{
  const source=`return [${value}].values().join("|")`;
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before checkpoint")})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated completed conversion");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:expected});
});

async function capture(source:string,expected:unknown,step=1,snapshot?:RunSnapshot):Promise<RunSnapshot>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((index=1)=>{
    if(index<step)throw new Error("Repeated native conversion prefix");
    if(index===step)entered.resolve();
  },"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Finished before checkpoint")})]);
  try{await execution.pause();return JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
}
async function resume(source:string,expected:unknown,snapshot:RunSnapshot){
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated completed conversion")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
}

it.each([
  'Object.prototype.toString.call(value)', 'Reflect.apply(Object.prototype.toString,value,[])',
  'Object.prototype.toString.bind(value)()', '(new Proxy(Object.prototype.toString,{})).call(value)'
])("preserves an Object tag getter through %s",async expression=>{
  const source=`const value={get [Symbol.toStringTag](){delete this[Symbol.toStringTag];mark();return "Saved"}};return ${expression}`;
  const snapshot=await capture(source,'[object Saved]');
  await resume(source,'[object Saved]',snapshot);
});

it("saves each Array join conversion and completed lookup",async()=>{
  const source=`const log=[];const value={get length(){delete this.length;mark(1);return {[Symbol.toPrimitive](){log.push("length");mark(2);return 2}}},
    get 0(){delete this[0];mark(5);return {toString(){log.push("value");mark(6);return "a"}}},get 1(){delete this[1];mark(7);return "b"}};
    const separator={get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark(3);return function(hint){log.push(hint);mark(4);return "|"}}};
    return [Array.prototype.join.call(value,separator),log]`;
  const expected=['a|b',['length','string','value']];
  let snapshot;
  for(let step=1;step<=7;step++)snapshot=await capture(source,expected,step,snapshot);
  await resume(source,expected,snapshot!);
});

it("saves RegExp source and flags getters and conversions in order",async()=>{
  const source=`const value={get source(){delete this.source;mark(1);return {toString(){mark(2);return "a"}}},
    get flags(){delete this.flags;mark(3);return {toString(){mark(4);return "gi"}}}};
    return RegExp.prototype.toString.call(value)`;
  let snapshot;
  for(let step=1;step<=4;step++)snapshot=await capture(source,'/a/gi',step,snapshot);
  await resume(source,'/a/gi',snapshot!);
});

it("saves Date primitive fallback after a suspended nonprimitive result",async()=>{
  const source=`const value={get toString(){delete this.toString;mark(1);return function(){mark(2);return {}}},
    get valueOf(){delete this.valueOf;mark(3);return function(){mark(4);return 17}}};
    return Date.prototype[Symbol.toPrimitive].call(value,"string")`;
  let snapshot;
  for(let step=1;step<=4;step++)snapshot=await capture(source,17,step,snapshot);
  await resume(source,17,snapshot!);
});

it.each(['factory','next'])("retains native frames used as an iterator %s",async operation=>{
  const source=`const done={next(){return {done:true}}};const receiver={join(){mark();return ${operation==='factory'?'done':'{done:true}'}}};
    const method=Array.prototype.toString.bind(receiver);const iterable=${operation==='factory'?'{[Symbol.iterator]:method}':'{[Symbol.iterator](){return this},next:method}'};
    for(const value of iterable)throw value;return 7;`;
  const snapshot=await capture(source,7);
  await resume(source,7,snapshot);
});

it("preserves cyclic arrays across a native join checkpoint",async()=>{
  const source='const a=[];a.push({toString(){mark();return "x"}},a,2);return a.join("|")';
  const snapshot=await capture(source,'x||2');
  await resume(source,'x||2',snapshot);
});

it.each(['throw','proxy'])("retains %s completion from a resumed native conversion",async kind=>{
  const source=kind==='throw'?`const reason={};try{Array.prototype.join.call([{toString(){mark();throw reason}}])}catch(e){return e===reason}`
    :`const value=new Proxy(Object.freeze({[Symbol.toStringTag]:"Original"}),{get(t,k){mark();return "Invalid"}});
      try{Object.prototype.toString.call(value)}catch(e){return e instanceof TypeError}`;
  const snapshot=await capture(source,true);
  await resume(source,true,snapshot);
});

it("retains native RegExp flag aggregation across successive getters",async()=>{
  const source='const value=/x/;Object.defineProperty(value,"global",{get(){mark(1);return true}});Object.defineProperty(value,"sticky",{get(){mark(2);return true}});return value.toString()';
  let snapshot=await capture(source,'/x/gy');
  snapshot=await capture(source,'/x/gy',2,snapshot);
  await resume(source,'/x/gy',snapshot);
});

it.each([false,true])("delivers cancellation through native conversions (caught=%s)",async caught=>{
  const source=`const log=[];const value={toString(){try{mark();log.push("missed")}
    ${caught?'catch(e){log.push(e.message)}':''}finally{log.push("finally")}return "x"}};
    try{log.push([value].join("|"))}catch(e){log.push("outer:"+e.message)}return log;`;
  const entered=Promise.withResolvers<void>();
  const controller=new AbortController();
  const original=run(source,{signal:controller.signal,bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  const outcome=original.then(value=>value,error=>({error:String(error)}));
  await entered.promise;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{controller.abort(new Error("stop"));original.resume();}
  const expected={ok:true,returnValue:caught?["stop","finally","x"]:["finally","outer:stop"]};
  expect(await outcome).toMatchObject(expected);
  expect(await run(source,{snapshot,signal:AbortSignal.abort(new Error("stop")),bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated conversion");
  },"re-issue")}})).toMatchObject(expected);
});

it("retains native join text without repeating work under the remaining budget",async()=>{
  const source='const value={toString(){let sum=0;for(let i=0;i<1000;i++)sum+=i;return "x".repeat(8000)}};return [value,{toString(){mark();return "y"}}].join("").length';
  const snapshot=await capture(source,8001);
  const bindings={mark:declareHostOperation(()=>{throw new Error("Repeated native work")},"re-issue")};
  expect(await run(source,{snapshot,bindings,budget:new Budget({maxSteps:150})})).toMatchObject({ok:true,returnValue:8001});
  await expect(run(source,{snapshot,bindings,budget:new Budget({dataSize:7000})})).rejects.toMatchObject({code:"budgetExceeded"});
});

it("retains a native frame during an async conversion hook's synchronous prefix",async()=>{
  const source='const value={async toString(){mark();return "x"},valueOf(){return "fallback"}};return [value].join("|")';
  const snapshot=await capture(source,'fallback');
  await resume(source,'fallback',snapshot);
});
