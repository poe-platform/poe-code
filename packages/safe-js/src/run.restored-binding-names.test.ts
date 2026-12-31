import {expect,it,vi} from "vitest";
import {Budget,createRealm,dump,run} from "./index.js";

it.each([false,true].flatMap(extension=>[false,true].map(callable=>({extension,callable}))))
("retains admitted binding names (extension=$extension,callable=$callable)",async({extension,callable})=>{
  const source=`p();'a,b'.split(',');return alreadyAdmittedName${callable?"()":""};`;
  const prefix=vi.fn(),callback=vi.fn(()=>42);const bindings={p:prefix,alreadyAdmittedName:callable?callback:42};
  const task=run(source,{bindings,extensions:extension?[]:undefined,budget:new Budget({arrayLength:1})});
  await expect(task).rejects.toMatchObject({budget:"arrayLength"});expect(prefix).toHaveBeenCalledOnce();expect(callback).not.toHaveBeenCalled();
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings,extensions:extension?[]:undefined,budget:new Budget({stringLength:1})}))
    .toMatchObject({ok:true,returnValue:42});
  expect(prefix).toHaveBeenCalledOnce();expect(callback).toHaveBeenCalledTimes(callable?2:0);
});

it.each([false,true])("restores a realm's admitted binding names (classicScripts=%s)",async classicScripts=>{
  let realm=createRealm({classicScripts,bindings:{alreadyAdmittedName:42}});
  try{
    await realm.evaluate("var a=alreadyAdmittedName;");
    for(let cycle=0;cycle<2;cycle++){
      const snapshot=JSON.parse(await dump(realm));await realm.close();
      realm=createRealm({snapshot,budget:new Budget({stringLength:1})});
      expect(await realm.evaluate(classicScripts?"a":"return a;"))
        .toMatchObject({ok:true,returnValue:42});
    }
  }finally{await realm.close();}
});

it("still admits newly supplied data under the restored string limit",async()=>{
  const original=createRealm({bindings:{alreadyAdmittedName:42}});let snapshot;
  try{snapshot=JSON.parse(await dump(original));}finally{await original.close();}
  const realm=createRealm({snapshot,bindings:{b:"new"},budget:new Budget({stringLength:1})});
  try{await expect(realm.evaluate("return alreadyAdmittedName;")).rejects.toMatchObject({budget:"stringLength",current:3});}
  finally{await realm.close();}
});
