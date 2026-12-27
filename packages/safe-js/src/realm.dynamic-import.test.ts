import {expect, it, vi} from "vitest";
import {createRealm} from "./realm.js";
import {dump} from "./dump.js";
import {declareHostOperation} from "./interp/host-bridge.js";

it.each([false,true])("keeps the original source referrer for imports from saved closures (restore=%s)",async restore=>{
  const sourceResolver=vi.fn(()=>({id:'dependency',source:'export const value=7'}));
  let realm=createRealm({sourceResolver});
  try{
    expect(await realm.evaluate(`globalThis.later=()=>import('./dep.js');`,{filename:'original.js'})).toMatchObject({ok:true});
    if(restore){
      const snapshot=JSON.parse(await dump(realm));
      await realm.close();
      realm=createRealm({snapshot,sourceResolver});
    }
    expect(await realm.evaluate(`return (await later()).value;`,{filename:'next.js'})).toMatchObject({ok:true,returnValue:7});
    expect(sourceResolver).toHaveBeenCalledWith('./dep.js','original.js',expect.any(Object));
  }finally{await realm.close();}
});

it.each([false,true])("reconnects source imports before cold-restored reactions run (classic=%s)",async classicScripts=>{
  const waiting=Promise.withResolvers<void>();
  const originalDone=Promise.withResolvers<unknown>();
  const sourceResolver=vi.fn(()=>({id:'dependency',source:'export const value=123'}));
  const realm=createRealm({classicScripts,sourceResolver,bindings:{wait:declareHostOperation(()=>waiting.promise,'re-issue'),done:(value:unknown)=>originalDone.resolve(value)}});
  let snapshot;
  try{
    expect(await realm.evaluate(`globalThis.pending=wait().then(()=>import('./dep.js')).then(m=>done(m.value),e=>done(e.name));undefined;`,{filename:'waiter.js'}))
      .toMatchObject({ok:true});
    snapshot=JSON.parse(await dump(realm));
    waiting.resolve();
    expect(await originalDone.promise).toBe(123);
  }finally{waiting.resolve();await realm.close();}
  sourceResolver.mockClear();
  const restoredDone=Promise.withResolvers<unknown>();
  const restored=createRealm({snapshot,sourceResolver,bindings:{wait:declareHostOperation(async()=>undefined,'re-issue'),done:(value:unknown)=>restoredDone.resolve(value)}});
  try{
    await dump(restored);
    expect(await restoredDone.promise).toBe(123);
    expect(sourceResolver).toHaveBeenCalledWith('./dep.js','waiter.js',expect.any(Object));
  }finally{await restored.close();}
});

it("restores a script import paused in its attribute getter without repeating the hook",async()=>{
  const entered=Promise.withResolvers<void>();
  const sourceResolver=vi.fn(()=>({id:'data',source:'{"value":7}',type:'json' as const}));
  const realm=createRealm({sourceResolver,bindings:{mark:()=>entered.resolve()}});
  const execution=realm.evaluate(`globalThis.result=await import('data',{get with(){mark();return {type:'json'}}});`,{filename:'original.js'});
  void execution.catch(()=>undefined);
  await entered.promise;
  let snapshot;
  try{await realm.pause();snapshot=JSON.parse(await dump(realm));}
  finally{realm.resume();await execution.catch(()=>undefined);await realm.close();}
  expect(await execution).toMatchObject({ok:true});
  const restored=createRealm({snapshot,sourceResolver,bindings:{mark:()=>{throw new Error('Repeated import hook')}}});
  try{
    expect(await restored.evaluate(`return result.default.value;`)).toMatchObject({ok:true,returnValue:7});
    expect(sourceResolver).toHaveBeenCalledWith('data','original.js',expect.objectContaining({attributes:[['type','json']]}));
  }finally{await restored.close();}
});
