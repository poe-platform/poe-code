import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each([false,true])("saves a queued intrinsic Promise adoption before its reaction attaches (reject=%s)",async reject=>{
  const source="const source=wait();const result=new Promise(resolve=>resolve(source));mark();try{return await result}catch(error){return error.message}";
  let reached!:()=>void,finish!:(value:number)=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const pending=new Promise<number>((resolve,fail)=>{finish=reject?fail:resolve;});
  const original=run(source,{bindings:{wait:declareHostOperation(()=>pending,"re-issue"),mark:declareHostOperation(()=>reached(),"re-issue")}});
  await ready;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{finish(7);original.resume();expect(await original).toMatchObject({ok:true,returnValue:reject?"7":7});}
  for(let cycle=0;cycle<2;cycle++){
    const next=new Promise<number>((resolve,fail)=>{finish=reject?fail:resolve;});
    const resumed=run(source,{snapshot,bindings:{
      wait:declareHostOperation(()=>next,"re-issue"),
      mark:declareHostOperation(()=>{throw new Error("Statement repeated");},"re-issue")
    }});
    try{snapshot=JSON.parse(await dump(resumed));}
    finally{finish(7);expect(await resumed).toMatchObject({ok:true,returnValue:reject?"7":7});}
  }
});
