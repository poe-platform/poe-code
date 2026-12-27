import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";
import {restore} from "./restore.js";

it.each(["then","catch","finally"].flatMap(method=>[false,true].map(async=>({method,async}))))
("retains $method callback frames (async=$async)",async({method,async})=>{
  const source=`let calls=0;const value=await Promise.${method==="catch"?"reject":"resolve"}(3).${method}(${async?"async ":""}()=>{calls++;mark();return 7});return [value,calls]`;
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[method==="finally"?3:7,1]});}
  for(const mutation of ["handler","receiver","argument","getter"]){
    const wire=structuredClone(snapshot);
    const reaction=Object.values(wire.heap as Record<string,Record<string,any>>).find(node=>node.kind==="promise-reaction"&&node.call)!;
    if(mutation==="handler")reaction[method==="catch"?"onRejected":"onFulfilled"]={kind:"undefined"};
    if(mutation==="receiver")reaction.call.thisValue=null;
    if(mutation==="argument")wire.heap[reaction.call.args.id].items=[9];
    if(mutation==="getter")reaction.call.getter=true;
    expect(()=>restore(wire,{source}),mutation).toThrow();
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated callback");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:[method==="finally"?3:7,1]});
});

it.each(["then","catch","finally"].flatMap(method=>[false,true].map(async=>({method,async}))))
("saves successive $method callback checkpoints and async handoff (async=$async)",async({method,async})=>{
  const source=`let calls=0;const result=await Promise.${method==="catch"?"reject":"resolve"}(3).${method}(${async?"async ":""}()=>{
    calls++;mark(1);calls++;mark(2);${async?"await Promise.resolve();calls++;mark(3);":""}return 7
  });return [result,calls]`;
  const expected=[method==="finally"?3:7,async?3:2];
  let snapshot;
  for(let step=1;step<=(async?3:2);step++){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<step)throw new Error("Repeated callback prefix");
      if(value===step)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Finished before checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated callback");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each(["then","catch","finally"])("resumes tail calls inside %s callbacks",async method=>{
  const source=`let calls=0;function target(value){calls++;mark();return value+4}
    const value=await Promise.${method==="catch"?"reject":"resolve"}(3).${method}(()=>target(3));return [value,calls]`;
  const expected=[method==="finally"?3:7,1];
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated tail prefix");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each([false,true])("delivers cancellation into live and restored callback frames (async=%s)",async async=>{
  const source=`const log=[];try{await Promise.resolve().then(${async?"async ":""}()=>{
    try{mark();log.push("missed")}catch(error){log.push(error.message)}finally{log.push("finally")}
  })}catch(error){log.push("outer:"+error.message)}return log`;
  const entered=Promise.withResolvers<void>();
  const controller=new AbortController();
  const bindings={mark:declareHostOperation(()=>entered.resolve(),"re-issue")};
  const original=run(source,{signal:controller.signal,bindings});
  const outcome=original.then(result=>result,error=>({error:String(error)}));
  await entered.promise;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{controller.abort(new Error("stop"));original.resume();}
  const expected=async?["stop","finally","outer:stop"]:["stop","finally"];
  expect(await outcome).toMatchObject({ok:true,returnValue:expected});
  const signal=AbortSignal.abort(new Error("stop"));
  expect(await run(source,{snapshot,signal,bindings})).toMatchObject({ok:true,returnValue:expected});
});

it.each(["callback.bind({n:4})","new Proxy(callback,{})"])("retains forwarded callback frames: %s",async callback=>{
  const source=`function callback(x){mark();return x+4}return await Promise.resolve(3).then(${callback})`;
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:7});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated callback");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:7});
});

it("retains callback locals and skips completed work within the remaining budget",async()=>{
  const source='return await Promise.resolve().then(()=>{let sum=0;for(let i=0;i<1000;i++)sum+=i;const data="x".repeat(8000);mark();return [sum,data.length]})';
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[499500,8000]});}
  const bindings={mark:declareHostOperation(()=>{throw new Error("Repeated callback");},"re-issue")};
  expect(await run(source,{snapshot,bindings,budget:new Budget({maxSteps:100})})).toMatchObject({ok:true,returnValue:[499500,8000]});
  await expect(run(source,{snapshot,bindings,budget:new Budget({dataSize:7000})})).rejects.toMatchObject({code:"budgetExceeded"});
});

it.each([false,true])("propagates fatal failure from a restored reaction (iterator cleanup=%s)",async iterator=>{
  const source=`function fail(){return 1+fail()}
    ${iterator?'const source={[Symbol.iterator](){return this},next(){return {value:Promise.reject(7),done:false}},return(){mark();fail()}};try{for await(const x of source){}}catch(error){return "caught"}'
      :'try{return await Promise.resolve().then(()=>{mark();return fail()})}catch(error){return "caught"}'}`;
  const entered=Promise.withResolvers<void>();
  const original=run(source,{budget:new Budget({maxCallDepth:12}),bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  const outcome=original.then(value=>value,error=>error);
  await entered.promise;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await outcome).toMatchObject({code:"budgetExceeded",budget:"callDepth"});}
  await expect(run(source,{snapshot,budget:new Budget({maxCallDepth:12}),bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated callback");
  },"re-issue")}})).rejects.toMatchObject({code:"budgetExceeded",budget:"callDepth"});
});
