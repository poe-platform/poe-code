import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each(["then","catch","finally"].flatMap(method=>[false,true].map(async=>({method,async}))))
("retains Promise subclass $method callback frames (async=$async)",async({method,async})=>{
  const source=`class P extends Promise{};let calls=0;const result=P.${method==="catch"?"reject":"resolve"}(3).${method}(${async?"async ":""}()=>{
    calls++;mark(1);calls++;mark(2);${async?"await 0;":""}return 7
  });return [await result,calls,result instanceof P]`;
  const expected=[method==="finally"?3:7,2,true];
  let snapshot;
  for(const step of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<step)throw new Error("Repeated callback prefix");
      if(value===step)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Finished before checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated callback");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:expected});
});
