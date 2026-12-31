import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each(["hasOwnProperty","propertyIsEnumerable"].flatMap(method=>[false,true].map(extension=>({method,extension}))))(
  "retains $method key conversion (extension=$extension)",async({method,extension})=>{
    const source=`prefix();const key={toString(){converted();return 1234567890123;}};
      return ({1234567890123:7}).${method}(key);`;
    const prefix=vi.fn(),converted=vi.fn();const bindings={prefix,converted};let snapshot:RunSnapshot|undefined;
    for(let cycle=0;cycle<2;cycle++){
      const task=run(source,{snapshot,bindings,extensions:extension?[]:undefined,budget:new Budget({stringLength:10})});
      await expect(task).rejects.toMatchObject({budget:"stringLength"});
      snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
      expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();
    }
    for(let cycle=0;cycle<2;cycle++)
      expect(await run(source,{snapshot,bindings,extensions:extension?[]:undefined,budget:new Budget({stringLength:20})}))
        .toMatchObject({ok:true,returnValue:true});
    expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();
  });

it.each(["hasOwnProperty","propertyIsEnumerable"])("resumes %s through coercion and proxy descriptor getters",async method=>{
  const source=`prefix();const key={ [Symbol.toPrimitive](hint){converted(hint);return 'x';}};
    const proxy=new Proxy({x:7},{getOwnPropertyDescriptor(t,k){trapped();return {
      get configurable(){read();return true;},enumerable:false,writable:true,value:7};}});
    return Object.prototype.${method}.call(proxy,key);`;
  const prefix=vi.fn(),converted=vi.fn(),trapped=vi.fn(),read=vi.fn();const bindings={prefix,converted,trapped,read};
  let snapshot:RunSnapshot|undefined,result;
  for(let cycle=0;cycle<50;cycle++){
    const task=run(source,{snapshot,bindings,budget:new Budget({maxSteps:3})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:method==="hasOwnProperty"});
  expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledExactlyOnceWith("string");
  expect(trapped).toHaveBeenCalledOnce();expect(read).toHaveBeenCalledOnce();
});

it.each(["hasOwnProperty","propertyIsEnumerable"])("finishes %s key conversion before rejecting a null receiver",async method=>{
  const source=`const key={toString(){converted();return 1234567890123;}};
    try{Object.prototype.${method}.call(null,key);}catch(e){return e instanceof TypeError;}`;
  const converted=vi.fn();const task=run(source,{bindings:{converted},budget:new Budget({stringLength:10})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{converted},budget:new Budget({stringLength:20})})).toMatchObject({ok:true,returnValue:true});
  expect(converted).toHaveBeenCalledOnce();
});

it.each(["hasOwnProperty","propertyIsEnumerable"])("validates %s admission checkpoints",async method=>{
  const {restore}=await import("./restore.js");
  const source=`return ({}).${method}(1234567890123);`;
  const task=run(source,{budget:new Budget({stringLength:10})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(()=>restore(snapshot,{source})).not.toThrow();
  expect(await run(source,{snapshot,budget:new Budget({stringLength:20})})).toMatchObject({ok:true,returnValue:false});
  for(const mutation of ["key","state","phase","operation"]){
    const wire=structuredClone(snapshot);
    const frame=Object.values(wire.heap).find((node:any)=>node.kind==="reflection-frame"&&node.operation===`Object.${method}`) as any;
    expect(frame.phase).toBe("key-admit");
    if(mutation==="key"||mutation==="state")frame[mutation]=frame.property;
    else if(mutation==="phase")frame.phase="read";
    else frame.operation="Object.toLocaleString";
    expect(()=>restore(wire,{source}),mutation).toThrow();
  }
});
