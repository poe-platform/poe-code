import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";
import {restore} from "./restore.js";

it.each(["done","value"].flatMap(property=>[
  {property,name:"for-of",body:"for(const value of source)return value"},
  {property,name:"spread",body:"return [...source][0]"},
  {property,name:"async from sync",body:"for await(const value of source)return value"},
  {property,name:"async iterator",async:true,body:"for await(const value of source)return value"},
  {property,name:"async delegate",async:true,body:"async function* f(){yield* source}return (await f().next()).value"},
  ...(property==="done"?[{property,name:"sync delegate",body:"function* f(){yield* source}return f().next().value"}]:[])
]))("resumes $property result getters in $name",async({property,body,async=false})=>{
  const source=`let calls=0;const source={[Symbol.${async?"asyncIterator":"iterator"}](){return this},next(){calls++;return {
    get done(){${property==="done"?"if(calls===1){delete this.done;mark();}":""}return calls>1},
    get value(){${property==="value"?"if(calls===1){delete this.value;mark();}":""}return 7}
  }}};${body}`;
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:7});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{
    mark:declareHostOperation(()=>{throw new Error("Repeated completed iterator work");},"re-issue")
  }})).toMatchObject({ok:true,returnValue:7});
});

it.each([
  {name:"for-of",reads:5,body:"const values=[];for(const x of source)values.push(x);return [values,calls,reads]"},
  {name:"spread",reads:5,body:"return [[...source],calls,reads]"},
  {name:"async from sync",reads:6,body:"const values=[];for await(const x of source)values.push(x);return [values,calls,reads]"},
  {name:"async iterator",async:true,reads:5,body:"const values=[];for await(const x of source)values.push(x);return [values,calls,reads]"},
  {name:"async delegate from sync",reads:6,body:"async function* f(){yield* source}const values=[];for await(const x of f())values.push(x);return [values,calls,reads]"},
  {name:"async delegate",async:true,reads:6,body:"async function* f(){yield* source}const values=[];for await(const x of f())values.push(x);return [values,calls,reads]"}
])("checkpoints successive result reads in $name",async({body,async=false,reads})=>{
  const source=`let calls=0,reads=0;const source={[Symbol.${async?"asyncIterator":"iterator"}](){return this},next(){calls++;return {
    get done(){reads++;if(calls===1){delete this.done;mark(1)}return calls>2},
    get value(){reads++;if(calls===1){delete this.value;mark(2)}return calls+6}
  }}};${body}`;
  // Delegation and the sync adapter read value even on the final done result.
  const expected=[[7,8],3,reads];
  let snapshot;
  for(const step of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<step)throw new Error("Repeated result getter");
      if(value===step)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Finished before checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
    for(const mutation of ["read","result","receiver","getter"]){
      const wire=structuredClone(snapshot);
      const state=Object.values(wire.heap as Record<string,{expressionStates?:Record<string,Record<string,unknown>>}>)
        .flatMap(node=>Object.values(node.expressionStates??{})).find(state=>["for-of-iterator","spread","yield-delegate"].includes(String(state.kind))&&state.call!==undefined)!;
      const adapter=(state.iterator as {read?:Record<string,unknown>}).read;
      if(mutation==="read"){if(adapter)adapter.property="invalid";else state.read="invalid";}
      if(mutation==="result"){if(adapter)adapter.iteration=null;else state.iteration=null;}
      if(mutation==="receiver")(state.call as Record<string,unknown>).thisValue=null;
      if(mutation==="getter")(state.call as Record<string,unknown>).getter=false;
      expect(()=>restore(wire,{source}),mutation).toThrow();
    }
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated result getter");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:expected});
});

it.each(["done","value"].flatMap(property=>[
  {property,name:"for-of",body:"for(const x of source){}",closes:0},
  {property,name:"spread",body:"[...source]",closes:0},
  {property,name:"async from sync",body:"for await(const x of source){}",closes:1},
  {property,name:"async iterator",async:true,body:"for await(const x of source){}",closes:0},
  {property,name:"async delegate from sync",body:"async function* f(){yield* source}await f().next()",closes:1},
  {property,name:"async delegate",async:true,body:"async function* f(){yield* source}await f().next()",closes:0},
  {property,name:"sync delegate",body:"function* f(){return yield* source}f().next()",done:true,closes:0}
]))("preserves throwing $property getter in $name",async({property,body,closes,async=false,done=false})=>{
  const source=`let closed=0;const source={[Symbol.${async?"asyncIterator":"iterator"}](){return this},next(){return {
    ${property==="done"?"":`done:${done},`}get ${property}(){delete this.${property};mark();throw 7}
  }},return(){closed++;return {done:true}}};try{${body};return "missed"}catch(error){return [error,closed]}`;
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[7,closes]});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated getter");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:[7,closes]});
});

it.each(["done","value"])("retains async-from-sync cleanup result %s getter",async property=>{
  const source=`const log=[];const source={[Symbol.iterator](){return this},next(){return {done:false,value:1}},return(){log.push("return");return {
    get done(){log.push("done");${property==="done"?"delete this.done;mark();":""}return true},
    get value(){log.push("value");${property==="value"?"delete this.value;mark();":""}return 9}
  }}};for await(const x of source)break;return log`;
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:["return","done","value"]});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated cleanup");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:["return","done","value"]});
});

it.each([{async:false,fromSync:false},{async:true,fromSync:false},{async:true,fromSync:true}])("retains a completed delegation result (async=$async, adapter=$fromSync)",async({async,fromSync})=>{
  const source=`const source={[Symbol.${async&&!fromSync?"asyncIterator":"iterator"}](){return this},next(){return {done:true,get value(){delete this.value;mark();return 7}}}};${async?"async ":""}function* f(){return yield* source}return (${async?"await ":""}f().next()).value`;
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:7});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated completed result");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:7});
});

it.each([false,true])("transitions a sync result getter to awaiting its value (delegate=%s)",async delegate=>{
  const source=`const source={[Symbol.iterator](){return this},next(){return {done:false,get value(){delete this.value;mark();return wait()}}}};${delegate?"async function* f(){yield* source}return (await f().next()).value":"for await(const x of source)return x"}`;
  let snapshot;
  for(const stage of ["getter","await"]){
    const entered=Promise.withResolvers<void>(),waiting=Promise.withResolvers<void>(),value=Promise.withResolvers<number>();
    const execution=run(source,{snapshot,bindings:{
      mark:declareHostOperation(()=>{if(stage!=="getter")throw new Error("Repeated getter");entered.resolve();},"re-issue"),
      wait:declareHostOperation(()=>{waiting.resolve();return value.promise;},"re-issue")
    }});
    await Promise.race([stage==="getter"?entered.promise:waiting.promise,execution.then(()=>{throw new Error("Finished before checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();value.resolve(7);expect(await execution).toMatchObject({ok:true,returnValue:7});}
  }
  expect(await run(source,{snapshot,bindings:{
    mark:declareHostOperation(()=>{throw new Error("Repeated getter");},"re-issue"),
    wait:declareHostOperation(()=>Promise.resolve(7),"re-issue")
  }})).toMatchObject({ok:true,returnValue:7});
});
