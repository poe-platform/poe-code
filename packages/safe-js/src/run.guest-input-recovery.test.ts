import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it("restores guest bindings used by source modules first imported after the checkpoint",async()=>{
  const owner=await run("let n=0;return()=>++n");
  expect(owner.ok).toBe(true);
  const source='const first=work();await wait();const late=await import("late");export const result=[first,late.value,work()]';
  const sourceResolver=(id:string)=>({id,source:"export const value=work()"});
  let finish!:()=>void;
  const pending=new Promise<void>(resolve=>{finish=resolve;});
  const original=run(source,{sourceType:"module",sourceResolver,
    bindings:{work:owner.returnValue,wait:declareHostOperation(()=>pending,"re-issue")}});
  let snapshot;
  try{snapshot=JSON.parse(await dump(original));}finally{finish();}
  expect(await original).toMatchObject({ok:true,returnValue:{result:[1,2,3]}});
  expect(await run(source,{snapshot,sourceResolver,
    bindings:{wait:declareHostOperation(()=>Promise.resolve(),"re-issue")}}))
    .toMatchObject({ok:true,returnValue:{result:[1,2,3]}});
});

it.each(["binding","module","source-module"].flatMap(kind=>[
  {kind,type:"function",owner:"let n=0;return()=>++n",call:"work()"},
  {kind,type:"class",owner:"return class Box{static n=0;constructor(){this.n=++Box.n}}",call:"new work().n"}
]))("restores a source-owned $type from a $kind without its original realm",async({kind,owner:ownerSource,call})=>{
  const owner=await run(ownerSource);
  expect(owner.ok).toBe(true);
  const source=`${kind!=="binding"?'import {work} from "work";':""}
    const first=${call};await wait();${kind==="source-module"?"export const result=":"return "}[first,${call}]`;
  const expected=kind==="source-module"?{result:[1,2]}:[1,2];
  let finish!:()=>void;
  const pending=new Promise<void>(resolve=>{finish=resolve;});
  const original=run(source,{
    ...(kind==="source-module"?{sourceType:"module" as const}:{}),
    ...(kind!=="binding"?{modules:{work:{work:owner.returnValue}}}:{}),
    bindings:{...(kind==="binding"?{work:owner.returnValue}:{}),wait:declareHostOperation(()=>pending,"re-issue")}
  });
  let snapshot;
  try{snapshot=JSON.parse(await dump(original));}finally{finish();}
  expect(await original).toMatchObject({ok:true,returnValue:expected});
  expect(await run(source,{snapshot,bindings:{wait:declareHostOperation(()=>Promise.resolve(),"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each(["binding","module"].flatMap(kind=>[false,true].map(called=>({kind,called}))))("still requires a native $kind operation (called=$called)",async({kind,called})=>{
  const source=`${kind==="module"?'import {work} from "work";':""}const first=${called?"work()":"0"};await wait();return [first,work()]`;
  let finish!:()=>void;
  const pending=new Promise<void>(resolve=>{finish=resolve;});
  const work=declareHostOperation(()=>3,"re-issue");
  const original=run(source,{...(kind==="module"?{modules:{work:{work}}}:{}),bindings:{...(kind==="binding"?{work}:{}),wait:declareHostOperation(()=>pending,"re-issue")}});
  let snapshot;
  try{snapshot=JSON.parse(await dump(original));}finally{finish();}
  expect(await original).toMatchObject({ok:true,returnValue:[called?3:0,3]});
  let reissued=0;
  await expect(run(source,{snapshot,bindings:{wait:declareHostOperation(()=>{reissued++;return Promise.resolve();},"re-issue")}}))
    .rejects.toThrow(/Missing/);
  expect(reissued).toBe(0);
});
