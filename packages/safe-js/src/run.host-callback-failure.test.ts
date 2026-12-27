import {expect,it} from "vitest";
import {Budget,createRealm,dump,run} from "./index.js";
import {runResources} from "./interp/resources.js";

it.each(["run","realm"].flatMap(api=>[
  {source:'return await host(()=>{for(;;){}})',limits:{maxSteps:500},budget:"steps"},
  {source:'return await host(Reflect.construct,function(){for(;;){}})',limits:{maxSteps:500},budget:"steps"},
  {source:'return await host(()=>Array(4))',limits:{arrayLength:3},budget:"arrayLength"},
  {source:'return await host(()=>"x".repeat(1000))',limits:{stringLength:500},budget:"stringLength"}
].map(test=>({...test,api}))))("preserves the fatal $budget error when a $api host catches its callback failure: $source",async({api,source,limits,budget})=>{
  const options={budget:new Budget(limits),bindings:{host:async(callback:(...args:unknown[])=>Promise<unknown>,target?:unknown)=>{
    try{await callback(...(target===undefined?[]:[target,[]]));}
    catch{return "host caught";}
    return "unexpected completion";
  }}};
  if(api==="run")await expect(run(source,options)).rejects.toMatchObject({code:"budgetExceeded",budget});
  else{
    const realm=createRealm(options);
    try{await expect(realm.evaluate(source)).rejects.toMatchObject({code:"budgetExceeded",budget});}
    finally{await realm.close();}
  }
});

it("preserves the original fatal error for dumps requested during asynchronous cleanup",async()=>{
  const cleanup=Promise.withResolvers<void>();
  const finish=Promise.withResolvers<void>();
  const execution=run('return await host(()=>Array(4))',{
    budget:new Budget({arrayLength:3}),bindings:{host:async(callback:()=>Promise<unknown>)=>{
      runResources.getStore()!.add(async()=>{cleanup.resolve();await finish.promise;});
      try{await callback();}catch{return "host caught";}
    }}
  });
  void execution.catch(()=>undefined);
  await cleanup.promise;
  try{await expect(dump(execution)).rejects.toMatchObject({code:"budgetExceeded",budget:"arrayLength"});}
  finally{finish.resolve();await expect(execution).rejects.toMatchObject({code:"budgetExceeded",budget:"arrayLength"});}
});
