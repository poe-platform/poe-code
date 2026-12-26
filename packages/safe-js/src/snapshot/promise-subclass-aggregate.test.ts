import {expect,it} from "vitest";
import {createRealm} from "../realm.js";
import {dump} from "../dump.js";

it.each(["all","allSettled","race","any"].flatMap(method=>[false,true].flatMap(discard=>[false,true].map(rejected=>({method,discard,rejected})))))(
  "restores $method producers through a forwarding Promise subclass (discard=$discard, rejected=$rejected)", async ({method,discard,rejected})=>{
    const original=createRealm();
    let snapshot;
    let expected;
    const complete='settle(42);const before=calls;try{const value=await aggregate;return [before,calls,value]}catch(error){return [before,calls,error instanceof AggregateError?error.errors:error]}';
    try {
      expect(await original.evaluate(`let calls=0;class Sub extends Promise {
        then(a,b){calls++;${discard ? '' : 'return '}super.then(a,b)}
      }let settle;const input=new Promise((resolve,reject)=>{settle=${rejected ? "reject" : "resolve"}});const aggregate=Sub.${method}([input]);`))
        .toMatchObject({ok:true});
      snapshot=JSON.parse(await dump(original));
      expected=await original.evaluate(complete);
      expect(expected.ok).toBe(true);
    } finally {await original.close();}
    for(let cycle=0;cycle<2;cycle++) {
      const restored=createRealm({snapshot});
      try {
        snapshot=JSON.parse(await dump(restored));
        expect(await restored.evaluate(complete)).toMatchObject({ok:true,returnValue:expected.returnValue});
      } finally {await restored.close();}
    }
  }
);
