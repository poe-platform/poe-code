import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each(["Object.fromEntries", "Object.groupBy"].flatMap(method=>[false,true].map(extension=>({method,extension}))))(
  "retains completed $method key conversion (extension=$extension)",async({method,extension})=>{
    const source=`prefix();const key={toString(){converted();return 1234567890123;}};
      function* items(){try{yield ${method==="Object.fromEntries"?"[key,7]":"7"};}finally{closed();}}
      return ${method}(items()${method==="Object.groupBy"?",()=>{called();return key;}":""})[1234567890123];`;
    const prefix=vi.fn(),converted=vi.fn(),closed=vi.fn(),called=vi.fn();
    const bindings={prefix,converted,closed,called};let snapshot:RunSnapshot|undefined;
    for(let cycle=0;cycle<2;cycle++){
      const execution=run(source,{snapshot,extensions:extension?[]:undefined,bindings,budget:new Budget({stringLength:10})});
      await expect(execution).rejects.toMatchObject({budget:"stringLength"});
      snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
      expect(snapshot?.execution).toBeDefined();expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();
      expect(closed).not.toHaveBeenCalled();expect(called).toHaveBeenCalledTimes(method==="Object.groupBy"?1:0);
    }
    for(let cycle=0;cycle<2;cycle++)
      expect(await run(source,{snapshot,extensions:extension?[]:undefined,bindings,budget:new Budget({stringLength:20})}))
        .toMatchObject({ok:true,returnValue:method==="Object.fromEntries"?7:[7]});
    expect(prefix).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();expect(closed).toHaveBeenCalledTimes(2);
    expect(called).toHaveBeenCalledTimes(method==="Object.groupBy"?1:0);
  });

it.each(["Object.fromEntries", "Object.groupBy"])("retains earlier symbol keys and aliases in %s",async method=>{
  const source=`const s=Symbol(),shared={};const key={
    toString(){converted();return {};},valueOf(){converted();return 1234567890123;}};
    const r=${method==="Object.fromEntries"
      ?"Object.fromEntries([[s,shared],{get 0(){read();return key;},get 1(){read();return shared;}},['__proto__',shared]])"
      :"Object.groupBy([shared,shared,shared],(_,i)=>{if(i<2)read();return i===0?s:i===1?key:'__proto__';})"};
    return ${method==="Object.fromEntries"
      ?"[r[s]===r[1234567890123],r.__proto__===r[s],Object.getPrototypeOf(r)===Object.prototype]"
      :"[r[s][0]===r[1234567890123][0],r.__proto__[0]===r[s][0],Object.getPrototypeOf(r)===null]"};`;
  const converted=vi.fn(),read=vi.fn();const bindings={converted,read};
  const execution=run(source,{bindings,budget:new Budget({stringLength:10})});
  await expect(execution).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings,budget:new Budget({stringLength:20})})).toMatchObject({ok:true,returnValue:[true,true,true]});
  expect(converted).toHaveBeenCalledTimes(2);expect(read).toHaveBeenCalledTimes(2);
});

it.each(["Object.fromEntries", "Object.groupBy"])("still closes the iterator on a later JavaScript exception in %s",async method=>{
  const source=`const reason={};const key={ [Symbol.toPrimitive](hint){converted(hint);return 1234567890123n;}};
    const bad={toString(){throw reason;}};
    function* items(){try{yield ${method==="Object.fromEntries"?"[key,7];yield [bad,8]":"key;yield bad"};}finally{closed();}}
    try{${method}(items()${method==="Object.groupBy"?",x=>x":""});}catch(e){return e===reason;}`;
  const converted=vi.fn(),closed=vi.fn();const bindings={converted,closed};
  const execution=run(source,{bindings,budget:new Budget({stringLength:10})});
  await expect(execution).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(closed).not.toHaveBeenCalled();
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings,budget:new Budget({stringLength:20})})).toMatchObject({ok:true,returnValue:true});
  expect(converted).toHaveBeenCalledExactlyOnceWith("string");expect(closed).toHaveBeenCalledTimes(2);
});

it.each(["Object.fromEntries", "Object.groupBy"])("validates the saved primitive key in %s",async method=>{
  const {restore}=await import("./restore.js");
  const source=`return ${method}(${method==="Object.fromEntries"?"[[undefined,7]]":"[7],()=>undefined"});`;
  const execution=run(source,{budget:new Budget({stringLength:3})});
  await expect(execution).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(()=>restore(snapshot,{source})).not.toThrow();
  expect(await run(source,{snapshot,budget:new Budget({stringLength:20})})).toMatchObject({ok:true,
    returnValue:{undefined:method==="Object.fromEntries"?7:[7]}});
  for(const mutation of ["key","conversion","property","call","phase",...(method==="Object.groupBy"?["operation"]:[])]){
    const wire=structuredClone(snapshot),heap=wire.heap;
    const frame=Object.values(heap).find((node:any)=>node.kind==="reflection-frame"&&node.operation===method) as any;
    const progress=heap[frame.state.id].entries;
    expect(progress.phase).toBe("key-admit");
    if(mutation==="key")progress.key=frame.state;
    else if(mutation==="conversion"||mutation==="property")progress[mutation]=frame.state;
    else if(mutation==="call")frame.call={};
    else if(mutation==="operation")frame.operation="Map.groupBy";
    else progress.phase=method==="Object.fromEntries"?"define":"append";
    expect(()=>restore(wire,{source}),mutation).toThrow();
  }
});
