import {expect,it} from "vitest";
import {run,dump,Budget,declareHostOperation,type RunSnapshot} from "./index.js";
it.each([
 ["named dependency", 'import {value} from "dep";mark();export const value2=(await import("dep")).value===value;', {value2:true}],
 ["side-effect dependency", 'import "dep";mark();export const value=(await import("dep")).value;', {value:7}],
 ["older snapshot", 'import {value} from "dep";mark();export const value2=(await import("dep")).value===value;', {value2:true}],
 ["live dependency", 'import {value,inc} from "dep";mark();inc();export const value2=[(await import("dep")).value,value];', {value2:[8,8]}],
 ["namespace cycle", 'import {value} from "dep";mark();const ns=await import("dep");export const value2=[ns.self===ns,ns.value===value];', {value2:[true,true]}],
 ["transitive dependency", 'import "middle";mark();export const value=(await import("dep")).value;', {value:7}]
] as const)("resumes import of %s without repeating graph preparation",async(label,source,expected)=>{
 const entered=Promise.withResolvers<void>();
 const original=run(source,{sourceType:"module",filename:"entry",sourceResolver:id=>({id,source:id==="middle"?'import "dep";':label==="live dependency"?'export let value=7;export function inc(){value++}':label==="namespace cycle"?'export const value=7;export * as self from "dep";':'export const value=7;'}),bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
 await entered.promise;
 let snapshot:RunSnapshot;
 try{await original.pause();snapshot=JSON.parse(await dump(original))}
 finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected})}
 if(label==="older snapshot"){
  const graph=Object.values(snapshot.heap!).find(node=>(node as {kind?:string}).kind==="source-module-graph") as {records:Array<{id:string;namespace?:unknown}>};
  delete graph.records.find(record=>record.id==="dep")!.namespace;
 }
 let result;
 for(let i=0;i<50;i++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1}),sourceResolver:id=>{if(label==="transitive dependency")return {id,source:"export const value=7;"};throw Error("Repeated resolver")},bindings:{mark:()=>{throw Error("Repeated prefix")}}});
  try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
  snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  expect(snapshot.moduleGraph).toBeDefined();
 }
 expect(result).toMatchObject({ok:true,returnValue:expected});
});
