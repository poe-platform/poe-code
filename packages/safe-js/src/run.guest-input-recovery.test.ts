import {expect,it,vi} from "vitest";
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

it.each(["binding","module"].flatMap(kind=>[false,true].map(called=>({kind,called}))))("requires a native $kind operation at its recovery boundary (called=$called)",async({kind,called})=>{
  const source=`${kind==="module"?'import {work} from "work";':""}const first=${called?"work()":"0"};await wait();try{return [first,work()]}catch{return "caught"}`;
  const entered=Promise.withResolvers<void>();
  const pending=Promise.withResolvers<void>();
  const originalWork=vi.fn(()=>3);
  const work=declareHostOperation(originalWork,"re-issue");
  const original=run(source,{...(kind==="module"?{modules:{work:{work}}}:{}),bindings:{...(kind==="binding"?{work}:{}),wait:declareHostOperation(()=>{entered.resolve();return pending.promise;},"re-issue")}});
  let snapshot;
  try{
    await Promise.race([entered.promise,original.then(()=>{throw new Error("Missing pending host call");})]);
    snapshot=JSON.parse(await dump(original));
  }finally{pending.resolve();}
  expect(await original).toMatchObject({ok:true,returnValue:[called?3:0,3]});
  const resumedWait=vi.fn(()=>Promise.resolve());
  const missing=run(source,{snapshot,bindings:{wait:declareHostOperation(resumedWait,"re-issue")}});
  if(kind==="module"){
    await expect(missing).rejects.toMatchObject({name:"HostCallResumabilityError",action:"external-reconciliation",
      message:"Missing restored module operation 'work:work'."});
    expect(resumedWait).toHaveBeenCalledOnce();
  }else{
    await expect(missing).rejects.toThrow(/Missing/);
    expect(resumedWait).not.toHaveBeenCalled();
  }
  const resumedWork=vi.fn(()=>5);
  const restoredWork=declareHostOperation(resumedWork,"re-issue");
  for(let cycle=0;cycle<2;cycle++){
    expect(await run(source,{snapshot,...(kind==="module"?{modules:{work:{work:restoredWork}}}:{}),
      bindings:{...(kind==="binding"?{work:restoredWork}:{}),wait:declareHostOperation(resumedWait,"re-issue")}}))
      .toMatchObject({ok:true,returnValue:[called?3:0,5]});
  }
  expect(originalWork).toHaveBeenCalledTimes(called?2:1);
  expect(resumedWork).toHaveBeenCalledTimes(2);
  expect(resumedWait).toHaveBeenCalledTimes(kind==="module"?3:2);
});

it.each([false,true])("does not require a native module operation unused after the checkpoint (called=%s)",async called=>{
  const source=`import {work} from "work";const first=${called?"work()":"0"};await wait();return first`;
  const entered=Promise.withResolvers<void>();
  const pending=Promise.withResolvers<void>();
  const work=vi.fn(()=>3);
  const original=run(source,{modules:{work:{work:declareHostOperation(work,"re-issue")}},
    bindings:{wait:declareHostOperation(()=>{entered.resolve();return pending.promise;},"re-issue")}});
  let snapshot;
  try{
    await Promise.race([entered.promise,original.then(()=>{throw new Error("Missing pending host call");})]);
    snapshot=JSON.parse(await dump(original));
  }finally{pending.resolve();}
  expect(await original).toMatchObject({ok:true,returnValue:called?3:0});
  const resumedWait=vi.fn(()=>Promise.resolve());
  for(let cycle=0;cycle<2;cycle++){
    expect(await run(source,{snapshot,bindings:{wait:declareHostOperation(resumedWait,"re-issue")}}))
      .toMatchObject({ok:true,returnValue:called?3:0});
  }
  expect(work).toHaveBeenCalledTimes(called?1:0);
  expect(resumedWait).toHaveBeenCalledTimes(2);
});
