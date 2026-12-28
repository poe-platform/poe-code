import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each(["checkpoint","await"].flatMap(suspension=>[false,true].map(thenable=>({suspension,thenable}))))(
  "resolves a returned Proxy after restoring $suspension (thenable=$thenable)",async({suspension,thenable})=>{
    const source=`let reads=0;async function f(){${suspension==="await"?"await wait();":"mark();"}
      return new Proxy({value:7},{get(t,k,r){if(k==="then"){reads++;return ${thenable?"resolve=>resolve({value:7})":"undefined"};}return Reflect.get(t,k,r);}});}
      const result=await f();return [result.value,reads];`;
    let snapshot;
    for(let cycle=0;cycle<2;cycle++){
      const entered=Promise.withResolvers<void>(),pending=Promise.withResolvers<void>();
      const execution=run(source,{snapshot,bindings:{
        mark:declareHostOperation(()=>entered.resolve(),"re-issue"),
        wait:declareHostOperation(()=>{entered.resolve();return pending.promise;},"re-issue")
      }});
      if(cycle && suspension==="checkpoint"){
        expect(await execution).toMatchObject({ok:true,returnValue:[7,1]});break;
      }
      await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing suspension");})]);
      try{if(suspension==="checkpoint")await execution.pause();snapshot=JSON.parse(await dump(execution));}
      finally{pending.resolve();execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[7,1]});}
    }
    expect(await run(source,{snapshot,bindings:{mark(){throw new Error("Repeated prefix");},wait:declareHostOperation(()=>undefined,"re-issue")}}))
      .toMatchObject({ok:true,returnValue:[7,1]});
  }
);
