import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";
import {restore} from "./restore.js";

it.each(["done","value"].flatMap(property=>[
  {property,name:"declaration",body:"const [value]=source;return value",expected:7},
  {property,name:"assignment",body:"let value;[value]=source;return value",expected:7},
  {property,name:"parameter",body:"function f([value]){return value}return f(source)",expected:7},
  {property,name:"rest",body:"const [...values]=source;return values",expected:[7,8]},
  ...(property==="done"?[{property,name:"elision",body:"const [,]=source;return calls",expected:1}]:[])
]))("resumes $property result getters in $name",async({property,body,expected})=>{
  const source=`let calls=0;const source={[Symbol.iterator](){return this},next(){calls++;return {
    get done(){${property==="done"?"if(calls===1){delete this.done;mark();}":""}return calls>2},
    get value(){${property==="value"?"if(calls===1){delete this.value;mark();}":""}return calls+6}
  }}};${body}`;
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{
    mark:declareHostOperation(()=>{throw new Error("Repeated completed iterator work");},"re-issue")
  }})).toMatchObject({ok:true,returnValue:expected});
});

it("checkpoints done, value and the following next call without repeating reads",async()=>{
  const source=`let calls=0;const source={[Symbol.iterator](){return this},next(){calls++;if(calls===2)mark(3);return {
    get done(){if(calls===1){delete this.done;mark(1)}return false},
    get value(){if(calls===1){delete this.value;mark(2)}return calls+6}
  }}};const [a,b]=source;return [a,b,calls]`;
  let snapshot;
  for(const step of [1,2,3]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<step)throw new Error("Repeated iterator work");
      if(value===step)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Finished before checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[7,8,2]});}
    if(step===3)continue;
    for(const mutation of ["read","result","receiver","getter","arguments"]){
      const wire=structuredClone(snapshot);
      const state=Object.values(wire.heap as Record<string,{expressionStates?:Record<string,Record<string,unknown>>}>)
        .flatMap(node=>Object.values(node.expressionStates??{})).find(state=>state.kind==="array-pattern")!;
      if(mutation==="read")state.read="invalid";
      if(mutation==="result")state.iteration=null;
      if(mutation==="receiver")(state.call as Record<string,unknown>).thisValue=null;
      if(mutation==="getter")(state.call as Record<string,unknown>).getter=false;
      if(mutation==="arguments")wire.heap[(state.call as {args:{id:number}}).args.id].items.push(1);
      expect(()=>restore(wire,{source}),mutation).toThrow();
    }
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated iterator work");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:[7,8,2]});
});

it.each(["done","value"])("preserves abrupt %s getter completion without closing the iterator",async property=>{
  const source=`const source={[Symbol.iterator](){return this},next(){return {
    ${property==="done"?"":"done:false,"}get ${property}(){mark();throw 7}
  }},return(){throw 8}};try{const [value]=source;return value}catch(error){return error}`;
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:7});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated completed getter work");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:7});
});
