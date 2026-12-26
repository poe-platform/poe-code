import {assert,expect,it} from "vitest";
import {createRealm} from "../realm.js";
import {dump} from "../dump.js";
import {run} from "../run.js";
import {Budget} from "../interp/budget.js";
import {invokeBuiltinClosure} from "../interp/builtin-call.js";
import {awaitSandboxValue} from "../interp/cancel.js";
import {isSandboxClosure} from "../interp/values.js";
import {serialize, type RuntimeSnapshotValue} from "./serialize.js";
import {restore} from "./restore.js";

it.each(["source","cleanup"].flatMap(stage=>[false,true].flatMap(initialReject=>[false,true].map(cleanupReject=>({stage,initialReject,cleanupReject})))))(
  "restores finally waiting on $stage (initialReject=$initialReject, cleanupReject=$cleanupReject)", async ({stage,initialReject,cleanupReject}) => {
    const settleStart=`start.${initialReject?'reject':'resolve'}(7);`;
    const source=`let calls=0;const start=Promise.withResolvers();const cleanup=Promise.withResolvers();
      const result=start.promise.finally(()=>{calls++;return cleanup.promise});${stage === "cleanup" ? settleStart : ''}`;
    let snapshot;
    for(let cycle=0;cycle<2;cycle++) {
      const budget=new Budget();
      const realm=createRealm({snapshot,budget});
      try {
        if(cycle === 0) expect(await realm.evaluate(source)).toMatchObject({ok:true});
        snapshot=JSON.parse(await dump(realm));
      } finally {await realm.close();}
      expect(budget.currentDataSize).toBe(0);
      expect([...budget.retainedValues()]).toEqual([]);
    }
    const realm=createRealm({snapshot});
    try {
      const result=await realm.evaluate(`${stage === "source" ? settleStart : ''}
        cleanup.${cleanupReject?'reject':'resolve'}("cleanup");let value;
        try{value=await result}catch(error){value="rejected:"+error}return [calls,value];`);
      expect(result).toMatchObject({ok:true,returnValue:[1,cleanupReject?'rejected:cleanup':initialReject?'rejected:7':7]});
    } finally {await realm.close();}
  }
);

it.each(["thenable","async","subclass"])("checkpoints finally before and during %s cleanup", async kind => {
  const source=`let calls=0;class Sub extends Promise{};
    const start=${kind === "subclass" ? 'Sub' : 'Promise'}.withResolvers();const cleanup=Promise.withResolvers();
    const result=start.promise.finally(${kind === "async" ? 'async ' : ''}()=>{calls++;
      return ${kind === "thenable" ? '{then(resolve){resolve(cleanup.promise)}}' : kind === "async" ? 'await cleanup.promise' : 'cleanup.promise'};});`;
  let snapshot;
  for(let cycle=0;cycle<3;cycle++) {
    const realm=createRealm({snapshot});
    try {
      if(cycle === 0) expect(await realm.evaluate(source)).toMatchObject({ok:true});
      if(cycle === 1) expect(await realm.evaluate('start.resolve(7);')).toMatchObject({ok:true});
      if(cycle === 2) expect(await realm.evaluate('cleanup.resolve(9);return [await result,calls,result instanceof Sub];'))
        .toMatchObject({ok:true,returnValue:[7,1,kind === "subclass"]});
      else snapshot=JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});

it.each(["resolve","reject"])("preserves the original %s value's alias and Error brand during cleanup", async action => {
  let snapshot;
  for(let cycle=0;cycle<3;cycle++) {
    const realm=createRealm({snapshot});
    try {
      if(cycle === 0) expect(await realm.evaluate(`const marker=new TypeError("original");
        const cleanup=Promise.withResolvers();const result=Promise.${action}(marker).finally(()=>cleanup.promise);`)).toMatchObject({ok:true});
      if(cycle === 2) expect(await realm.evaluate(`cleanup.resolve();let value;
        try{value=await result}catch(error){value=error}return [value===marker,value instanceof TypeError,value.message];`))
        .toMatchObject({ok:true,returnValue:[true,true,"original"]});
      else snapshot=JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});

it("retains observable finally wrappers through interpreter snapshots", async () => {
  const source=`let fulfilled,rejected;const cleanup=Promise.withResolvers();
    Promise.prototype.finally.call({then(a,b){fulfilled=a;rejected=b;}},()=>cleanup.promise);
    fulfilled.self=fulfilled;fulfilled.marker=7;
    return async()=>{const result=fulfilled(42);cleanup.resolve(0);
      return [await result,fulfilled.self===fulfilled,fulfilled.marker,fulfilled.name,fulfilled.length,rejected.length];};`;
  const fresh=await run(source);
  assert(fresh.ok);
  let read=fresh.returnValue;
  let budget=new Budget();
  for(let cycle=0;cycle<2;cycle++) {
    const snapshot=serialize({source,currentAstNodeId:1,
      scopeChain:[{id:"module",bindings:{read:read as RuntimeSnapshotValue}}],
      callStack:[],pendingPromises:[],moduleBindings:{}});
    budget=new Budget();
    const binding=restore(JSON.parse(JSON.stringify(snapshot)),{source,budget}).currentScope.lookup("read");
    assert(binding.found);
    read=binding.value;
  }
  assert(isSandboxClosure(read));
  const value=await invokeBuiltinClosure(read,[],budget,undefined,undefined);
  expect(await awaitSandboxValue(value,undefined,budget)).toEqual([42,true,7,"",1,1]);
});
