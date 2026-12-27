import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";
import {restore} from "./restore.js";

it.each([false,true].flatMap(getter=>[false,true].map(delegate=>({getter,delegate}))))
("retains rejection cleanup frames (getter=$getter, delegate=$delegate)",async({getter,delegate})=>{
  const source=`const reason=new RangeError("bad value"),log=[];const source={
    [Symbol.iterator](){return this},next(){log.push("next");return {done:false,value:Promise.reject(reason)}},
    ${getter?'get return(){log.push("getter");delete this.return;mark();return function(){log.push("return");throw 9}}':'return(){log.push("return");delete this.return;mark();throw 9}'}
  };try{${delegate?'async function* f(){yield* source}await f().next()':'for await(const value of source){}'}}catch(error){return [error===reason,error instanceof RangeError,log]}`;
  const expected=[true,true,getter?["next","getter","return"]:["next","return"]];
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  for(const mutation of ["source","receiver","argument","close"]){
    const wire=structuredClone(snapshot);
    const reaction=Object.values(wire.heap as Record<string,Record<string,any>>).find(node=>node.kind==="promise-reaction"&&node.call)!;
    if(mutation==="source")wire.heap[reaction.source.id].status="fulfilled";
    if(mutation==="receiver")reaction.call.thisValue=null;
    if(mutation==="argument")wire.heap[reaction.call.args.id].items=[9];
    if(mutation==="close")delete reaction.iterator.close;
    expect(()=>restore(wire,{source}),mutation).toThrow();
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated cleanup");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:expected});
});

it.each(["throw 9","return 9","return {done:true}"])("saves successive cleanup getter and method checkpoints: %s",async completion=>{
  const source=`const reason=new RangeError("original"),log=[];const source={
    [Symbol.iterator](){return this},next(){log.push("next");return {done:false,value:Promise.reject(reason)}},
    get return(){delete this.return;log.push("getter");mark(1);return function(){log.push("return");mark(2);${completion}}}
  };try{for await(const x of source){}}catch(error){return [error===reason,log]}`;
  const expected=[true,["next","getter","return"]];
  let snapshot;
  for(const step of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<step)throw new Error("Repeated cleanup prefix");
      if(value===step)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Finished before checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated cleanup");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});
