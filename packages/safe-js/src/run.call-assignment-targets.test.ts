import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

const assignments=["=","+=","-=","*=","/=","%=","**=","<<=",">>=",">>>=","&=","^=","|="].map(operator=>`f() ${operator} g()`);
const updates=["++f()","--f()","f()++","f()--"];
it.each([...assignments,...updates,"for(f() of [1]){}","for(f() in {x:1}){}"])("evaluates a sloppy call target before ReferenceError: %s",async expression=>{
  const body=`const log=[];function f(){log.push("f");return {valueOf(){log.push("coerce");return 1}}}
    function g(){log.push("rhs");return 1}try{${expression};return "missed"}catch(error){return [error instanceof ReferenceError,log]}`;
  expect(await run(`return Function(${JSON.stringify(body)})()`)).toMatchObject({ok:true,returnValue:[true,["f"]]});
});

it.each(["f()=1","++f()","f()--","for(f() of [1]){}","for(f() in {x:1}){}"])("rejects strict call assignment targets: %s",async expression=>{
  expect(await run(`try{Function(${JSON.stringify(`"use strict";${expression}`)});return false}catch(error){return error instanceof SyntaxError}`))
    .toMatchObject({ok:true,returnValue:true});
});

it.each(["f()&&=1","f()||=1","f()??=1","f?.()=1","f?.x()=1","[f()]=[1]","({x:f()}={x:1})","new f()=1"])("keeps invalid assignment syntax rejected: %s",async expression=>{
  expect(await run(`try{Function(${JSON.stringify(expression)});return false}catch(error){return error instanceof SyntaxError}`))
    .toMatchObject({ok:true,returnValue:true});
});

it.each(["f()=g()","++f()","f()--","for(f() of source){}","for(f() in {x:1}){}"])("restores a call target before throwing and closing: %s",async expression=>{
  const body=`const log=[];function f(){log.push("f");mark();return 1}function g(){log.push("rhs");return 1}
    const source={[Symbol.iterator](){return this},next(){log.push("next");return {done:false,value:1}},return(){log.push("close");return {done:true}}};
    try{${expression};return "missed"}catch(error){return [error instanceof ReferenceError,log]}`;
  const source=`return Function("mark",${JSON.stringify(body)})(mark)`;
  const expected=[true,expression.includes("of source")?["next","f","close"]:["f"]];
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated call target");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each(["f()=g()","f()+=g()","++f()","for(f() of source){}"])("preserves abrupt completion of the call target: %s",async expression=>{
  const body=`const reason={};const log=[];function f(){log.push("f");throw reason}function g(){log.push("rhs")}
    const source={[Symbol.iterator](){return this},next(){return {done:false,value:1}},return(){log.push("close");throw 9}};
    try{${expression}}catch(error){return [error===reason,log]}`;
  expect(await run(`return Function(${JSON.stringify(body)})()`))
    .toMatchObject({ok:true,returnValue:[true,expression.includes("of source")?["f","close"]:["f"]]});
});

it.each(["for(f() of []){}","for(f() in {}){}","for(f() in null){}"])("does not evaluate a call target without an iteration: %s",async expression=>{
  expect(await run(`return Function(${JSON.stringify(`let calls=0;function f(){calls++}${expression};return calls`)})()`))
    .toMatchObject({ok:true,returnValue:0});
});
