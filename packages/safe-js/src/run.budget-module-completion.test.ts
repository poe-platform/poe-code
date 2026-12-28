import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ["direct", 'mark();export const value=7;', {value:7}],
  ["live binding", 'export let value=0;mark();value=7;', {value:7}],
  ["star", 'export * from "dep";mark();', {shared:1}],
  ["ambiguous", 'export * from "left";export * from "right";mark();export const value=7;', {value:7}],
  ["namespace", 'export * as dep from "dep";mark();export const value=7;', {dep:{shared:1},value:7}],
  ["cycle", 'export * as self from "entry";mark();export const value=7;', {value:7}],
  ["older snapshot", 'mark();export const value=7;', {value:7}]
] as const)("retains the %s namespace through one-step module completion",async(label,source,value)=>{
  const entered=Promise.withResolvers<void>();
  const original=run(source,{sourceType:"module",filename:"entry",
    sourceResolver:id=>({id,source:id==="entry"?source:`export const shared=${id==="right"?2:1};`}),
    bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot:RunSnapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original))}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:value})}
  if(label==="older snapshot"){
    const graph=Object.values(snapshot.heap!).find(node=>(node as {kind?:string}).kind==="source-module-graph") as {records:Array<{namespace?:unknown}>};
    delete graph.records[0]!.namespace;
  }
  let result;
  for(let slice=0;slice<30;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1}),
      sourceResolver:()=>{throw new Error("Repeated source resolution")},
      bindings:{mark:()=>{throw new Error("Repeated completed prefix")}}});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({code:"budgetExceeded",budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.moduleGraph).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:value});
  if(result?.ok&&label==="cycle")expect((result.returnValue as {self:unknown}).self).toBe(result.returnValue);
  if(result?.ok&&label==="ambiguous")expect(Object.keys(result.returnValue as object)).toEqual(["value"]);
});
