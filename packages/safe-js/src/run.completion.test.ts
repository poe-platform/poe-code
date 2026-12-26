import {expect, it} from "vitest";
import {run} from "./run.js";
import {dump} from "./dump.js";
import {declareHostOperation} from "./interp/host-bridge.js";

it.each([
  "1;2;",
  "if(true){1;}",
  "try{1;}finally{}",
  "try{throw 1}catch{2;}",
  "try{1;}finally{await wait();}",
  "try{throw 1}catch{2;await wait();}"
])("does not expose statement completion as a run return: %s", async source => {
  let finish!:()=>void;
  const pending=new Promise<void>(resolve=>{finish=resolve;});
  const execution=run(source,{bindings:{wait:declareHostOperation(()=>pending,"re-issue")}});
  let saved: string;
  try {saved=await dump(execution);}
  finally {finish();await execution;}
  const result=await execution;
  expect(result.ok).toBe(true);
  expect(result).not.toHaveProperty("returnValue");
  const restored=await run(source,{snapshot:JSON.parse(saved),bindings:{wait:declareHostOperation(()=>Promise.resolve(),"re-issue")}});
  expect(restored.ok).toBe(true);
  expect(restored).not.toHaveProperty("returnValue");
});

it("keeps the single-expression shorthand and explicit return values", async () => {
  await expect(run("1;")).resolves.toMatchObject({ok:true,returnValue:1});
  await expect(run("try{return 2}finally{3;}")).resolves.toMatchObject({ok:true,returnValue:2});
});
