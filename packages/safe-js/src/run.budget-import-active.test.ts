import {expect,it} from "vitest";
import {run,dump,Budget,declareHostOperation,type RunSnapshot} from "./index.js";

it.each([
  ["synchronous", 'mark();export const value=7;', 7],
  ["awaited", 'mark();await Promise.resolve();export const value=7;', 7],
  ["nested", 'import {value} from "leaf";export {value};', 7],
  ["cycle", 'import {other} from "leaf";export const value=other+6;', 7],
  ["concurrent", 'mark();export const value=7;', true],
  ["async rejection", 'mark();await Promise.resolve();throw new Error("boom");', "boom"],
  ["rejected", 'mark();throw new Error("boom");', "boom"]
] as const)("resumes an import paused during %s dependency evaluation",async(label,dependency,expected)=>{
  const source=label==="concurrent"?'const [a,b]=await Promise.all([import("dep"),import("dep")]);export const value=a===b&&a.value===7;':'let value;try{value=(await import("dep")).value}catch(e){value=e.message}export {value};';
  const entered=Promise.withResolvers<void>();
  const original=run(source,{sourceType:"module",filename:"entry",
    sourceResolver:id=>({id,source:id==="leaf"?(label==="cycle"?'import "dep";mark();export const other=1;':'mark();export const value=7;'):dependency}),
    bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw Error("Dependency completed before pause")})]);
  let snapshot:RunSnapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original))}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:{value:expected}})}
  let result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1}),
      sourceResolver:()=>{throw Error("Repeated resolver")},bindings:{mark:()=>{throw Error("Repeated prefix")}}});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.moduleGraph).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:{value:expected}});
});
