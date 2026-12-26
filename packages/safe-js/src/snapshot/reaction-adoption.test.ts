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

it.each(["then","catch","async","async-await","thenable","thenable-adoption","resolve-adoption","subclass"].flatMap(kind=>[false,true].map(reject=>({kind,reject}))))(
  "checkpoints a completed $kind callback while its returned value is pending (reject=$reject)", async ({kind,reject}) => {
    const receiver=kind === "catch" ? 'Promise.reject("initial")' : kind === "subclass" ? 'class Sub extends Promise {}' : '';
    const returned=kind === "resolve-adoption" ? '{then(resolve){calls++;resolve(c.promise)}}' : kind === "thenable-adoption" ? '{then(resolve){resolve(c.promise)}}' : kind === "thenable" ? '{then(resolve,reject){c.promise.then(resolve,reject)}}' : kind === "async-await" ? 'await c.promise' : 'c.promise';
    const source=`let calls=0;const c=Promise.withResolvers();${kind === "subclass" ? receiver+';' : ''}
      const result=${kind === "resolve-adoption" ? 'Promise.resolve' : kind === "catch" ? receiver+'.catch' : kind === "subclass" ? 'Sub.resolve().then' : 'Promise.resolve().then'}(
        ${kind === "resolve-adoption" ? returned : ((kind === "async" || kind === "async-await") ? 'async ' : '')+'()=>{calls++;return '+returned+';}'});`;
    let snapshot;
    for(let cycle=0;cycle<2;cycle++) {
      const realm=createRealm({snapshot});
      try {
        if(cycle === 0) expect(await realm.evaluate(source)).toMatchObject({ok:true});
        snapshot=JSON.parse(await dump(realm));
      } finally {await realm.close();}
    }
    const restored=createRealm({snapshot});
    try {
      expect(await restored.evaluate(`c.${reject?'reject':'resolve'}(7);let value;
        try{value=await result}catch(error){value="rejected:"+error}return [calls,value];`))
        .toMatchObject({ok:true,returnValue:[1,reject?'rejected:7':7]});
    } finally {await restored.close();}
  }
);

it.each([false,true])("restores a completed callback's adopted result through interpreter snapshots (reject=%s)", async reject => {
  const source=`let calls=0;const c=Promise.withResolvers();
    const result=Promise.resolve().then(()=>{calls++;return c.promise});
    return async()=>{c.${reject?'reject':'resolve'}(7);let value;
      try{value=await result}catch(error){value="rejected:"+error}return [calls,value];};`;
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
  const result=await invokeBuiltinClosure(read,[],budget,undefined,undefined);
  expect(await awaitSandboxValue(result,undefined,budget)).toEqual([1,reject?'rejected:7':7]);
});
