import {expect, it} from "vitest";
import {run} from "../../run.js";

it.each(["sort", "toSorted"])("bounds guest comparisons for %s on reversed input", async method => {
  const result=await run(`const input=Array.from({length:128},(_,i)=>127-i);let calls=0;const result=input.${method}((a,b)=>{calls++;return a-b});return [calls,result.every((v,i)=>v===i)]`);
  expect(result.ok).toBe(true);
  const [calls, sorted]=result.returnValue as [number,boolean];
  expect(sorted).toBe(true);
  expect(calls).toBeLessThanOrEqual(128*7);
});
