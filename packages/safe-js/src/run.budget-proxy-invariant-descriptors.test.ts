import {expect,it} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  ["has accessor", `let calls=0;const t={};Object.defineProperty(t,"x",{get(){throw 1},configurable:true});Object.preventExtensions(t);const inner=new Proxy(t,{isExtensible(){calls++;return false}});const p=new Proxy(inner,{has(){calls++;return false}});try{return ["x" in p,calls]}catch(e){return [e instanceof TypeError,calls,"caught"]}`],
  ["defineProperty accessor", `let calls=0;const t={};Object.defineProperty(t,"x",{get(){throw 1}});const inner=new Proxy(t,{isExtensible(){calls++;return true}});const p=new Proxy(inner,{defineProperty(){calls++;return true}});try{return [Reflect.defineProperty(p,"x",{get(){throw 2}}),calls]}catch(e){return [e instanceof TypeError,calls,"caught"]}`],
  ["defineProperty enumerable", `let calls=0;const t={};Object.defineProperty(t,"x",{value:1,enumerable:true});const inner=new Proxy(t,{isExtensible(){calls++;return true}});const p=new Proxy(inner,{defineProperty(){calls++;return true}});try{return [Reflect.defineProperty(p,"x",{value:2}),calls]}catch(e){return [e instanceof TypeError,calls,"caught"]}`],
  ["has", `let calls=0;const t={};Object.defineProperty(t,"x",{value:1,configurable:true});Object.preventExtensions(t);const inner=new Proxy(t,{isExtensible(){calls++;return false}});const p=new Proxy(inner,{has(){calls++;return false}});try{return ["x" in p,calls]}catch(e){return [e instanceof TypeError,calls,"caught"]}`],
  ["defineProperty", `let calls=0;const t={};Object.defineProperty(t,"x",{value:1});const inner=new Proxy(t,{isExtensible(){calls++;return true}});const p=new Proxy(inner,{defineProperty(){calls++;return true}});try{return [Reflect.defineProperty(p,"x",{value:2}),calls]}catch(e){return [e instanceof TypeError,calls,"caught"]}`]
])("retains the target descriptor during %s invariant checks",async(_label,source)=>{
  const expected={ok:true,returnValue:[true,2,"caught"]};
  expect(await run(source)).toMatchObject(expected);
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<180;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error,String(error)).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});
