import {expect,it} from "vitest";
import {Budget,createRealm,run} from "./index.js";
import {invokeBuiltinClosure} from "./interp/builtin-call.js";
import {isSandboxClosure,isSandboxPromise} from "./interp/values.js";

it.each(["call","construct","builtin","run host","realm host"])("uses the caller's cancellation owner for a foreign async target through %s",async(entry)=>{
  const foreignController=new AbortController();
  const foreign=(await run('return async function(){await Promise.resolve();return 42}',{signal:foreignController.signal})).returnValue;
  foreignController.abort(new Error("foreign aborted"));
  const budget=new Budget();
  const options={budget,bindings:{foreign,host:async(callback:()=>Promise<unknown>)=>callback()}};
  if(entry==="run host")expect(await run('return await host(foreign)',options)).toMatchObject({ok:true,returnValue:42});
  else if(entry==="realm host"){
    const realm=createRealm(options);
    try{expect(await realm.evaluate('return await host(foreign)')).toMatchObject({ok:true,returnValue:42});}
    finally{await realm.close();}
  }else{
    const caller=(await run('return function(target){return target()}',{budget})).returnValue;
    if(!isSandboxClosure(caller))throw new Error("Expected caller");
    const value=await(entry==="builtin"?invokeBuiltinClosure(caller,[foreign],budget,undefined,undefined)
      :entry==="construct"?caller.construct!([foreign]):caller.call([foreign]));
    expect(isSandboxPromise(value)).toBe(true);
    if(isSandboxPromise(value))expect(await value.promise).toBe(42);
  }
});

it("keeps concurrent external tail calls on their own cancellation signals",async()=>{
  const foreign=(await run('return async function(){await Promise.resolve();return 42}')).returnValue;
  const controllers=[new AbortController(),new AbortController()];
  const callers=await Promise.all(controllers.map(controller=>run('return function(target){return target()}',{signal:controller.signal})));
  controllers[0]!.abort(new Error("caller aborted"));
  const results=await Promise.allSettled(callers.map(async result=>{
    if(!isSandboxClosure(result.returnValue))throw new Error("Expected caller");
    const value=await result.returnValue.call([foreign]);
    return isSandboxPromise(value)?await value.promise:value;
  }));
  expect(results[0]).toMatchObject({status:"rejected",reason:{message:"caller aborted"}});
  expect(results[1]).toMatchObject({status:"fulfilled",value:42});
});

it("retains the defining execution's signal for a direct exported call",async()=>{
  const controller=new AbortController();
  const result=await run('return async function(){await Promise.resolve();return 42}',{signal:controller.signal});
  controller.abort(new Error("direct aborted"));
  if(!isSandboxClosure(result.returnValue))throw new Error("Expected function");
  const value=await result.returnValue.call([]);
  expect(isSandboxPromise(value)).toBe(true);
  if(isSandboxPromise(value))await expect(value.promise).rejects.toMatchObject({message:"direct aborted"});
});

it("routes cancellation after foreign async tail calls have suspended",async()=>{
  const foreign=(await run('return async function(entered){entered();try{await new Promise(()=>{})}catch(error){return error.message}}')).returnValue;
  const controllers=[new AbortController(),new AbortController()];
  const entered=controllers.map(()=>Promise.withResolvers<void>());
  const callers=await Promise.all(controllers.map((controller,index)=>run('return target=>target(entered)',{
    signal:controller.signal,bindings:{entered:entered[index]!.resolve}
  })));
  const pending=callers.map(async result=>{
    if(!isSandboxClosure(result.returnValue))throw new Error("Expected caller");
    const value=await result.returnValue.call([foreign]);
    if(!isSandboxPromise(value))throw new Error("Expected async result");
    return await value.promise;
  });
  let secondDone=false;
  void pending[1]!.then(()=>{secondDone=true;});
  await Promise.all(entered.map(entry=>entry.promise));
  controllers[0]!.abort(new Error("first"));
  expect(await pending[0]).toBe("first");
  expect(secondDone).toBe(false);
  controllers[1]!.abort(new Error("second"));
  expect(await pending[1]).toBe("second");
});
