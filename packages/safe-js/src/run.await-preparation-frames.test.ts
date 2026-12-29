import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([
  {name: "promise constructor getter", source: "let n=0;const value=Promise.resolve(7);Object.defineProperty(value,'constructor',{get(){n++;mark();return Promise;}});return [await value,n];", expected: [7,1]},
  {name: "completed operand effects", source: "let n=0;function value(){n++;return {get then(){mark();return r=>r(7);}};}return [await value(),n];", expected: [7,1]},
  {name: "self-deleting constructor getter", source: "let n=0;const value=Promise.resolve(7);Object.defineProperty(value,'constructor',{configurable:true,get(){n++;delete this.constructor;mark();return Promise;}});return [await value,n];", expected: [7,1]},
  {name: "constructor getter rejection", source: "const reason={};const value=Promise.resolve(7);Object.defineProperty(value,'constructor',{get(){mark();throw reason;}});try{await value;}catch(e){return e===reason;}", expected: true},
  {name: "then getter rejection", source: "const reason={};try{await {get then(){mark();throw reason;}};}catch(e){return e===reason;}", expected: true},
  {name: "then getter returning no method", source: "let n=0;const value={get then(){if(++n===1)mark();return undefined;}};return [await value===value,n];", expected: [true,1]},
  {name: "then getter returning a method", source: "let n=0;const value={get then(){n++;mark();return r=>r(7);}};return [await value,n];", expected: [7,1]},
  {name: "Proxy then lookup", source: "let n=0;const value=new Proxy({},{get(t,k){if(k==='then'){n++;mark();return r=>r(7);}}});return [await value,n];", expected: [7,1]},
  {name: "inherited then getter", source: "const value=Object.create({get then(){mark();return r=>r(7);}});return await value;", expected: 7},
  {name: "bound constructor getter", source: "const value=Promise.resolve(7);function ctor(){mark();return Promise;}Object.defineProperty(value,'constructor',{get:ctor.bind(null)});return await value;", expected: 7},
  {name: "Proxy constructor getter", source: "const value=Promise.resolve(7);Object.defineProperty(value,'constructor',{get:new Proxy(function(){mark();return Promise;},{})});return await value;", expected: 7},
  {name: "overridden public resolve", source: "const value=Promise.resolve(7);Object.defineProperty(value,'constructor',{get(){mark();return Promise;}});Promise.resolve=()=>{throw 9;};return await value;", expected: 7},
  {name: "subclass constructor", source: "class P extends Promise{};const value=P.resolve(7);let n=0;Object.defineProperty(value,'constructor',{get(){if(++n===1)mark();return P;}});return [await value,n];", expected: [7,2]},
  {name: "async function", source: "async function f(){const value=Promise.resolve(7);Object.defineProperty(value,'constructor',{get(){mark();return Promise;}});return await value;}return await f();", expected: 7},
  {name: "async generator await", source: "async function* f(){const value=Promise.resolve(7);Object.defineProperty(value,'constructor',{get(){mark();return Promise;}});yield await value;}return (await f().next()).value;", expected: 7},
])("retains $name across repeated restoration", async ({source, expected}) => {
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing await preparation checkpoint");})]);
  let snapshot;
  try {await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally {execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated await preparation");}}}))
      .toMatchObject({ok:true,returnValue:expected});
});

it("resumes successive preparation checkpoints without repeating either getter", async () => {
  const source="let n=0;const value=Promise.resolve(7);Object.defineProperty(value,'constructor',{get(){n++;mark(1);n++;mark(2);return Promise;}});const result=await value;return [result,await {get then(){n++;mark(3);return r=>r(8);}},n];";
  let snapshot;
  for(const point of [1,2,3]) {
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<point)throw new Error("Repeated preparation effect");
      if(n===point)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing preparation checkpoint");})]);
    try {await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally {execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[7,8,3]});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated preparation effect");}}}))
    .toMatchObject({ok:true,returnValue:[7,8,3]});
});

it("does not journal internal await wrappers", async () => {
  const result=await run("for(let i=0;i<4;i++)await 0;return 7;");
  expect(result).toMatchObject({ok:true,returnValue:7});
  expect(result.snapshot.promiseReplay).toBeUndefined();
});

it("does not keep replay history for promises created by an awaited constructor getter", async () => {
  const result=await run("const value=Promise.resolve(7);Object.defineProperty(value,'constructor',{get(){Promise.resolve(8);return Promise;}});return await value;");
  expect(result).toMatchObject({ok:true,returnValue:7});
  expect(result.snapshot.promiseReplay).toBeUndefined();
});
