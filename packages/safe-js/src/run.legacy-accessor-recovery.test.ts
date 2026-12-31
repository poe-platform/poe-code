import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each(["__defineGetter__","__defineSetter__","__lookupGetter__","__lookupSetter__"].flatMap(method=>[false,true].map(extension=>({method,extension}))))(
  "retains $method key conversion (extension=$extension)",async({method,extension})=>{
    const define=method.startsWith("__define"),kind=method.includes("Getter")?"get":"set";
    const source=`prefix();const key={toString(){converted();return 1234567890123;}};
      const object={get 1234567890123(){return 7;},set 1234567890123(v){}};const fn=()=>7;
      ${define?`object.${method}(key,fn);return Object.getOwnPropertyDescriptor(object,1234567890123).${kind}===fn;`
        :`const found=object.${method}(key);return found===Object.getOwnPropertyDescriptor(object,1234567890123).${kind};`}`;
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

it.each(["get","set"])("retains the current prototype and descriptor lookup for %s",async kind=>{
  const method=kind==="get"?"__lookupGetter__":"__lookupSetter__";
  const source=`const fn=()=>7;
    const parent=new Proxy({}, {getOwnPropertyDescriptor(){parentRead();return {
      configurable:true,enumerable:true,get ${kind}(){fieldRead();return fn;}};}});
    const child=new Proxy({}, {getOwnPropertyDescriptor(){childRead();return undefined;},getPrototypeOf(){parentLookup();return parent;}});
    return Object.prototype.${method}.call(child,'x')===fn;`;
  const parentRead=vi.fn(),fieldRead=vi.fn(),childRead=vi.fn(),parentLookup=vi.fn();
  const bindings={parentRead,fieldRead,childRead,parentLookup};let snapshot:RunSnapshot|undefined,result;
  for(let cycle=0;cycle<60;cycle++){
    const task=run(source,{snapshot,bindings,budget:new Budget({maxSteps:3})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:true});
  for(const fn of [parentRead,fieldRead,childRead,parentLookup])expect(fn).toHaveBeenCalledOnce();
});

it.each(["get","set"])("retains the proxy %s definition and symbol identity",async kind=>{
  const method=kind==="get"?"__defineGetter__":"__defineSetter__";
  const source=`const target={},s=Symbol(),fn=()=>7;
    const proxy=new Proxy(target,{defineProperty(t,k,d){trapped();return Reflect.defineProperty(t,k,d);}});
    Object.prototype.${method}.call(proxy,s,fn);return Object.getOwnPropertyDescriptor(target,s).${kind}===fn;`;
  const trapped=vi.fn();let snapshot:RunSnapshot|undefined,result;
  for(let cycle=0;cycle<50;cycle++){
    const task=run(source,{snapshot,bindings:{trapped},budget:new Budget({maxSteps:3})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:true});expect(trapped).toHaveBeenCalledOnce();
});

it.each(["__defineGetter__","__lookupSetter__"])("retains the boxed receiver for %s",async method=>{
  const source=`const key={toString(){converted();return 1234567890123;}};
    return Object.prototype.${method}.call(7,key,()=>8);`;
  const converted=vi.fn();const task=run(source,{bindings:{converted},budget:new Budget({stringLength:10})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{converted},budget:new Budget({stringLength:20})})).toMatchObject({ok:true,returnValue:undefined});
  expect(converted).toHaveBeenCalledOnce();
});

it.each(["__defineGetter__","__defineSetter__","__lookupGetter__","__lookupSetter__"])("validates the saved %s receiver and key",async method=>{
  const {restore}=await import("./restore.js");
  const source=`return ({}).${method}(1234567890123,()=>7);`;
  const task=run(source,{budget:new Budget({stringLength:10})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(()=>restore(snapshot,{source})).not.toThrow();
  expect(await run(source,{snapshot,budget:new Budget({stringLength:20})})).toMatchObject({ok:true,returnValue:undefined});
  for(const mutation of ["phase","target","current","depth","property","call","key"]){
    const wire=structuredClone(snapshot);
    const frame=Object.values(wire.heap).find((node:any)=>node.kind==="reflection-frame"&&node.operation===`Object.${method}`) as any;
    expect(frame.phase).toBe("key-admit");const progress=wire.heap[frame.state.id].entries;
    if(mutation==="phase")progress.phase="prototype";
    else if(mutation==="target")progress.target=null;
    else if(mutation==="current")progress.current=frame.property;
    else if(mutation==="depth")progress.depth=1;
    else if(mutation==="property")progress.property=frame.property;
    else if(mutation==="call")frame.call={};
    else frame.key=frame.property;
    expect(()=>restore(wire,{source}),mutation).toThrow();
  }
});
