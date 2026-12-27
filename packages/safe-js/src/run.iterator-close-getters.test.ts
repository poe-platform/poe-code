import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([
  {name: "for-of break", body: "for(const value of source)break;return 7"},
  {name: "for-of return", body: "for(const value of source)return 7"},
  {name: "for-of throw", body: "try{for(const value of source)throw 7}catch(error){return error}"},
  {name: "throwing cleanup getter", throwValue: 7, body: "try{for(const value of source)break}catch(error){return error}"},
  {name: "original throw wins", throwValue: 8, body: "try{for(const value of source)throw 7}catch(error){return error}"},
  {name: "array pattern", body: "const [value]=source;return 7"},
  {name: "empty pattern", body: "const []=source;return 7"},
  {name: "async from sync close", body: "for await(const value of source)break;return 7"},
  {name: "async iterator close", async: true, body: "for await(const value of source)break;return 7"},
  {name: "delegated return", body: "function* f(){yield* source}const g=f();g.next();return g.return(7).value"},
  {name: "delegated missing throw", body: "function* f(){yield* source}const g=f();g.next();try{g.throw(7)}catch(error){return error instanceof TypeError?7:0}"},
  {name: "delegated throw getter", property: "throw", body: "function* f(){return yield* source}const g=f();g.next();return g.throw(7).value"},
  {name: "async delegated return", async: true, body: "async function* f(){yield* source}const g=f();await g.next();return (await g.return(7)).value"}
])("resumes iterator cleanup in $name", async ({body, async=false, property="return", throwValue}) => {
  const source = `const source={ [Symbol.${async ? "asyncIterator" : "iterator"}](){return this},
    next(){return {done:false,value:1}},get ${property}(){delete this.${property};mark();
      ${throwValue === undefined ? "return function(value){return {done:true,value:value??7}}" : `throw ${throwValue}`}}};${body}`;
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:7});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{
    mark:declareHostOperation(()=>{throw new Error("Repeated completed cleanup lookup");},"re-issue")
  }})).toMatchObject({ok:true,returnValue:7});
});

it("checkpoints a cleanup getter and its returned method in sequence",async()=>{
  const source=`const log=[];const source={[Symbol.iterator](){return this},next(){return {done:false,value:7}},
    get return(){delete this.return;log.push('getter');mark(1);return function(){log.push('method');mark(2);return {done:true}}}};
    const [value]=source;return [value,log];`;
  let snapshot;
  for(const step of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<step)throw new Error("Repeated completed cleanup");
      if(value===step)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Finished before checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[7,["getter","method"]]});}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated completed cleanup");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:[7,["getter","method"]]});
});
