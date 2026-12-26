import {expect, it} from "vitest";
import {Budget, createRealm, run} from "./index.js";

it("keeps sequential runs distinct when sharing an execution budget", async () => {
  const budget=new Budget();
  const source='globalThis.read=()=>((s)=>s)`cached`;globalThis.cached=read();Promise.prototype.marker=7;return eval';
  const first=(await run(source,{budget})).returnValue;
  const second=(await run("return eval",{budget})).returnValue;
  expect(await run(`return [first("Promise.prototype.marker"),second("Promise.prototype.marker"),
    first("Promise.prototype")===second("Promise.prototype"),
    first("Promise.prototype.constructor===Promise"),first("read()===cached"),
    first("Object.getPrototypeOf(new Uint8Array(1).buffer)===ArrayBuffer.prototype")];`,
    {bindings:{first,second}})).toMatchObject({ok:true,returnValue:[7,undefined,false,true,true,true]});
});

it("starts a fresh realm when reusing a closed realm's execution budget", async () => {
  const budget=new Budget();
  const first=createRealm({budget});
  try {expect(await first.evaluate("Promise.prototype.marker=7;return 1")).toMatchObject({ok:true,returnValue:1});}
  finally {await first.close();}
  const second=createRealm({budget});
  try {expect(await second.evaluate("return [Promise.prototype.marker,Promise.prototype.constructor===Promise]"))
    .toMatchObject({ok:true,returnValue:[undefined,true]});}
  finally {await second.close();}
});

it("restores distinct retained realms after their accounting budget is reused", async () => {
  const {declareHostOperation,dump}=await import("./index.js");
  const budget=new Budget();
  const first=(await run('globalThis.read=()=>((s)=>s)`cached`;globalThis.cached=read();return eval',{budget})).returnValue;
  const second=(await run('return eval',{budget})).returnValue;
  const source=`const prior=first("cached");mark();return [first("read()")===prior,
    first("ArrayBuffer.prototype")!==second("ArrayBuffer.prototype"),
    first("Object.getPrototypeOf(new Uint8Array(1).buffer)===ArrayBuffer.prototype")];`;
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{first,second,mark:declareHostOperation(()=>reached(),"re-issue")}});
  await Promise.race([ready,original.then(()=>{throw new Error("Completed before checkpoint");})]);
  await original.pause();
  let snapshot;
  try{snapshot=JSON.parse(await dump(original));}finally{original.resume();}
  expect(await original).toMatchObject({ok:true,returnValue:[true,true,true]});
  expect(await run(source,{snapshot,bindings:{first,second,
    mark:declareHostOperation(()=>{throw new Error("Completed work repeated");},"re-issue")
  }})).toMatchObject({ok:true,returnValue:[true,true,true]});
});

it.each([
  'Object.getPrototypeOf("a".match(/a/))===Array.prototype',
  'Object.getPrototypeOf("a".matchAll(/a/g))===Object.getPrototypeOf(/a/g[Symbol.matchAll]("a"))',
  'Object.getPrototypeOf("a".matchAll(/a/g).next().value)===Array.prototype'
])("uses the execution realm for regexp results with a supplied budget: %s", async expression => {
  expect(await run(`return ${expression}`,{budget:new Budget()}))
    .toMatchObject({ok:true,returnValue:true});
});
