import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";
import {Budget} from "./interp/budget.js";
import {createPendingPromiseCapability} from "./interp/promise.js";
import type {SandboxValue} from "./interp/values.js";
import {captureGuestHeapNode} from "./snapshot/guest-heap.js";

it.each([false,true])("rejects unrepresented native resolution instead of waiting for readiness (thenable=%s)",async thenable=>{
  let finish!:(value:number)=>void;
  let reads=0;
  const native=new Promise<number>(resolve=>{finish=resolve;});
  const external=thenable?{get then(){reads++;return native.then.bind(native)}}:native;
  const capability=createPendingPromiseCapability(new Budget());
  capability.resolve.call([external as unknown as SandboxValue]);
  const before=reads;
  try{
    expect(()=>captureGuestHeapNode(capability.promise,value=>value))
      .toThrow("unrepresented promise continuation");
    expect(reads).toBe(before);
  }finally{finish(7);await capability.promise.promise;}
});

it.each([
  {value:"{label:7}",expected:[0,7]},
  {value:"{get then(){reads++;return undefined},label:7}",expected:[1,7]},
  {value:"{get then(){reads++;throw 7}}",expected:[1,7]}
])("captures object await settlement without repeating then lookup: $value",async({value,expected})=>{
  const source=`let reads=0;let result;try{result=(await ${value}).label}catch(e){result=e}
    await wait();return [reads,result]`;
  let finish!:()=>void;
  const pending=new Promise<void>(resolve=>{finish=resolve;});
  const original=run(source,{bindings:{wait:declareHostOperation(()=>pending,"re-issue")}});
  let snapshot;
  try{snapshot=JSON.parse(await dump(original));}finally{finish();}
  expect(await original).toMatchObject({ok:true,returnValue:expected});
  expect(await run(source,{snapshot,bindings:{wait:declareHostOperation(()=>Promise.resolve(),"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});
