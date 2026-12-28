import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";
import {restore} from "./restore.js";

it.each(["done","value"].flatMap(property=>[false,true].flatMap(getter=>[false,true].map(delegate=>({property,getter,delegate})))))
("retains $property failure without closing the iterator (getter=$getter, delegate=$delegate)",async({property,getter,delegate})=>{
  const source=`const reason=new TypeError("bad result"),log=[];const source={
    [Symbol.iterator](){return this},next(){log.push("next");return {${property==="value"?"done:false,":""}get ${property}(){log.push("read");mark();throw reason}}},
    ${getter?'get return(){log.push("getter");delete this.return;mark();return function(){log.push("return");return {done:true}}}':'return(){log.push("return");delete this.return;mark();return {done:true}}'}
  };try{${delegate?'async function* f(){yield* source}await f().next()':'for await(const value of source){}'}}catch(error){return [error===reason,error instanceof TypeError,log]}`;
  const expected=[true,true,["next","read"]];
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before cleanup checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated cleanup");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:expected});
});

it.each(["throw","primitive","object"])("checkpoints cleanup getter and method while preserving the original error (%s)",async completion=>{
  const source=`const reason={message:"original"},log=[];const source={
    [Symbol.iterator](){return this},next(){log.push("next");return {done:false,get value(){log.push("read");return Promise.reject(reason)}}},
    get return(){log.push("getter");delete this.return;mark(1);return function(){log.push("return");mark(2);${completion==="throw"?"throw 9":completion==="primitive"?"return 0":"return {done:true}"}}}
  };try{for await(const x of source){}}catch(error){return [error===reason,log]}`;
  const expected=[true,["next","read","getter","return"]];
  let snapshot;
  for(const step of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<step)throw new Error("Repeated cleanup work");
      if(value===step)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Finished before checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated cleanup work");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:expected});
});

it.each(["next","constructor"])("retains %s exception with specification-defined cleanup",async position=>{
  const source=`const reason=new RangeError("failed"),log=[];const value=Promise.resolve(7);
  Object.defineProperty(value,"constructor",{get(){log.push("constructor");throw reason}});
  const source={[Symbol.iterator](){return this},next(){log.push("next");${position==="next"?"mark();throw reason":"return {done:false,value}"}},return(){log.push("return");mark();return {done:true}}};
  try{for await(const x of source){}}catch(error){return [error===reason,error instanceof RangeError,log]}`;
  const expected=[true,true,position==="next"?["next"]:["next","constructor","return"]];
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  if(position==="constructor"){
    for(const mutation of ["reason","callee","getter"]){
      const wire=structuredClone(snapshot);
      const owner=Object.values(wire.heap as Record<string,{expressionStates?:Record<string,{iterator?:{cleanup?:Record<string,unknown>}}>}>)
        .flatMap(node=>Object.values(node.expressionStates??{})).find(state=>state.iterator?.cleanup!==undefined)!;
      const cleanup=owner.iterator!.cleanup!;
      if(mutation==="reason")delete cleanup.reason;
      if(mutation==="callee")cleanup.callee=null;
      if(mutation==="getter")cleanup.getter=!(cleanup.getter??false);
      expect(()=>restore(wire,{source}),mutation).toThrow();
    }
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated cleanup");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});
