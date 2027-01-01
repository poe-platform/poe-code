import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

const cases:[string,unknown][]=[
  ["object[key]",7],["object[key]=9",9],["key in object",true],["delete object[key]",true],
  ["Reflect.get(object,key)",7],["Reflect.has(object,key)",true],["Reflect.set(object,key,9)",true],
  ["Reflect.deleteProperty(object,key)",true],["Reflect.defineProperty(object,key,{value:9})",true],
  ["Reflect.getOwnPropertyDescriptor(object,key).value",7],["Object.getOwnPropertyDescriptor(object,key).value",7],
  ["Object.hasOwn(object,key)",true],["Object.defineProperty(object,key,{value:9})[1234567890123]",9]
];
it.each(cases.flatMap(([expression,expected])=>[false,true].map(extension=>({expression,expected,extension}))))(
  "retains key output admission for $expression (extension=$extension)",async({expression,expected,extension})=>{
    const source=`const key={toString(){mark();return 1234567890123;}};const object={1234567890123:7};return ${expression};`;
    const mark=vi.fn();let snapshot:RunSnapshot|undefined;
    for(let cycle=0;cycle<2;cycle++){
      const execution=run(source,{snapshot,extensions:extension?[]:undefined,bindings:{mark},budget:new Budget({stringLength:10})});
      await expect(execution).rejects.toMatchObject({budget:"stringLength"});
      snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
      expect(snapshot?.execution).toBeDefined();expect(mark).toHaveBeenCalledOnce();
    }
    for(let cycle=0;cycle<2;cycle++)
      expect(await run(source,{snapshot,extensions:extension?[]:undefined,bindings:{mark},budget:new Budget({stringLength:20})}))
        .toMatchObject({ok:true,returnValue:expected});
    expect(mark).toHaveBeenCalledOnce();
  });

it("does not repeat receiver evaluation or query the proxy before key admission",async()=>{
  const source=`const key={toString(){converted();return 1234567890123;}};
    const proxy=new Proxy({1234567890123:7},{get(t,k){queried();return t[k];}});
    function target(){prepared();return proxy;}return Reflect.get(target(),key);`;
  const prepared=vi.fn(),converted=vi.fn(),queried=vi.fn();let snapshot:RunSnapshot|undefined;
  for(let cycle=0;cycle<2;cycle++){
    const execution=run(source,{snapshot,bindings:{prepared,converted,queried},budget:new Budget({stringLength:10})});
    await expect(execution).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(prepared).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();expect(queried).not.toHaveBeenCalled();
  }
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings:{prepared,converted,queried},budget:new Budget({stringLength:20})}))
      .toMatchObject({ok:true,returnValue:7});
  expect(prepared).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();expect(queried).toHaveBeenCalledTimes(2);
});

it.each(["1234567890123","undefined"])("retains direct primitive key %s admission",async key=>{
  const source=`prefix();return Reflect.has({},${key});`;
  const prefix=vi.fn();const execution=run(source,{bindings:{prefix},budget:new Budget({stringLength:3})});
  await expect(execution).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{prefix},budget:new Budget({stringLength:20})})).toMatchObject({ok:true,returnValue:false});
  expect(prefix).toHaveBeenCalledOnce();
});

it("retains numeric key admission for an existing array data property",async()=>{
  const source="const value=Object.assign([],{1234567890123:7});prefix();return value[1234567890123];";
  const prefix=vi.fn();let snapshot:RunSnapshot|undefined;
  for(let cycle=0;cycle<2;cycle++){
    const execution=run(source,{snapshot,bindings:{prefix},budget:new Budget({stringLength:10})});
    await expect(execution).rejects.toMatchObject({budget:"stringLength",current:13});
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    expect(prefix).toHaveBeenCalledOnce();
  }
  expect(await run(source,{snapshot,bindings:{prefix},budget:new Budget({stringLength:20})}))
    .toMatchObject({ok:true,returnValue:7});
  expect(prefix).toHaveBeenCalledOnce();
});

it("rejects invalid saved key admission states",async()=>{
  const {restore}=await import("./restore.js");
  const source="const key={toString(){return 1234567890123;}};return Reflect.has({},key);";
  const execution=run(source,{budget:new Budget({stringLength:10})});
  await expect(execution).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
  expect(()=>restore(snapshot,{source})).not.toThrow();
  for(const mutation of ["operation","phase","conversion","call","state","key"]){
    const wire=structuredClone(snapshot);
    const frame=Object.values(wire.heap).find((node:any)=>node.kind==="reflection-frame"&&node.phase==="key-admit") as any;
    if(mutation==="operation")frame.operation="Promise.catch";
    else if(mutation==="phase")frame.phase="key";
    else if(mutation==="conversion")frame.conversion={phase:"ordinary-call",index:0,hook:{kind:"undefined"}};
    else if(mutation==="call")frame.call={};
    else if(mutation==="state")frame.state=frame.property;
    else frame.key=frame.property;
    expect(()=>restore(wire,{source}),mutation).toThrow();
  }
});
