import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it.each([
  "return (await Promise.resolve('x'.repeat(10000))).length;",
  "async function f(){return (await Promise.resolve('x'.repeat(10000))).length;}return await f();",
  "try {await Promise.reject('x'.repeat(10000));}catch(e){return e.length;}"
])("transfers an awaited value into its execution frame: %s",async source=>{
  expect(await run(source,{budget:new Budget({dataSize:source.includes("reject")?32000:22000})}))
    .toMatchObject({ok:true,returnValue:10000});
});

it.each(["fulfilled","rejected"])("retains %s resumption under the same budget after restore",async status=>{
  const source=`await wait();try{return (await Promise.${status==="fulfilled"?"resolve":"reject"}('x'.repeat(10000))).length;}catch(e){return e.length;}`;
  const pending=Promise.withResolvers<void>();
  const execution=run(source,{budget:new Budget({dataSize:source.includes("reject")?32000:22000}),bindings:{wait:declareHostOperation(()=>pending.promise,"re-issue")}});
  let snapshot;
  try{snapshot=JSON.parse(await dump(execution));}
  finally{
    pending.resolve();
    expect(await execution).toMatchObject({ok:true,returnValue:10000});
  }
  expect(await run(source,{snapshot,budget:new Budget({dataSize:source.includes("reject")?32000:22000}),bindings:{wait:declareHostOperation(()=>undefined,"re-issue")}})).toMatchObject({ok:true,returnValue:10000});
});
