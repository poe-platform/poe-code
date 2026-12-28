import {expect,it} from "vitest";
import {run,dump,Budget,declareHostOperation,type RunSnapshot} from "./index.js";
it.each([
 ["static dependency", 'import * as dep from "dep";mark();export const value=(await import("dep")).value;', {value:7}],
 ["namespace identity", 'import * as dep from "dep";mark();export const value=[(await import("dep"))===dep,(await import("dep"))===dep];', {value:[true,true]}],
 ["earlier dynamic import", 'const dep=await import("dep");mark();export const value=(await import("dep"))===dep;', {value:true}],
 ["cached error", 'let first;try{await import("dep")}catch(e){first=e;}mark();let second;try{await import("dep")}catch(e){second=e;}export const value=first===second;', {value:true}],
 ["JSON", 'import data from "dep" with {type:"json"};mark();export const value=(await import("dep",{with:{type:"json"}})).default===data;', {value:true}]
] as const)("resumes import of %s without repeating graph preparation",async(label,source,expected)=>{
 const entered=Promise.withResolvers<void>();
 const original=run(source,{sourceType:"module",filename:"entry",sourceResolver:id=>label==="JSON"?{id,type:"json",source:'{"value":7}'}:{id,source:label==="cached error"?'throw new Error("failure");':'export const value=7;'},bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
 await entered.promise;
 let snapshot:RunSnapshot;
 try{await original.pause();snapshot=JSON.parse(await dump(original))}
 finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected})}
 let result;
 for(let i=0;i<50;i++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:label==="JSON"?8:1}),sourceResolver:()=>{throw Error("Repeated resolver")},bindings:{mark:()=>{throw Error("Repeated prefix")}}});
  try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
  snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  expect(snapshot.moduleGraph).toBeDefined();
 }
 expect(result).toMatchObject({ok:true,returnValue:expected});
});

it("resumes an import whose module is already awaiting a host operation",async()=>{
 const source='export const value=(await import("dep")).value;';
 const entered=Promise.withResolvers<void>();
 const waiting=Promise.withResolvers<void>();
 const original=run(source,{sourceType:"module",filename:"entry",sourceResolver:id=>({id,source:'await gate();export const value=7;'}),bindings:{gate:declareHostOperation(()=>{entered.resolve();return waiting.promise},"re-issue")}});
 await entered.promise;
 let snapshot:RunSnapshot;
 try{snapshot=JSON.parse(await dump(original))}
 finally{waiting.resolve();expect(await original).toMatchObject({ok:true,returnValue:{value:7}})}
 let result;
 for(let i=0;i<50;i++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1}),sourceResolver:()=>{throw Error("Repeated resolver")},bindings:{gate:declareHostOperation(()=>Promise.resolve(),"re-issue")}});
  try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
  snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  expect(snapshot.moduleGraph).toBeDefined();
 }
 expect(result).toMatchObject({ok:true,returnValue:{value:7}});
});
