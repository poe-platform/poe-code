import {expect,it,vi} from "vitest";
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([false,true])("retains computed object key conversion across budget recovery (extension=%s)",async extension=>{
  const source='const key={toString(){mark();return "a".repeat(20);}};const object={[key]:7};return Object.values(object)[0];';
  const mark=vi.fn();let snapshot:RunSnapshot|undefined;
  for(let cycle=0;cycle<2;cycle++){
    const execution=run(source,{snapshot,extensions:extension?[]:undefined,bindings:{mark},budget:new Budget({stringLength:10})});
    await expect(execution).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();expect(mark).toHaveBeenCalledOnce();
  }
  expect(await run(source,{snapshot,extensions:extension?[]:undefined,bindings:{mark},budget:new Budget({stringLength:30})}))
    .toMatchObject({ok:true,returnValue:7});
  expect(mark).toHaveBeenCalledOnce();
});

it.each([false,true])("retains completed object key coercion before string admission (extension=%s)",async extension=>{
  const source='const key={toString(){mark();return 1234567890123;}};const object={[key]:7};return Object.values(object)[0];';
  const mark=vi.fn();let snapshot:RunSnapshot|undefined;
  for(let cycle=0;cycle<2;cycle++){
    const execution=run(source,{snapshot,extensions:extension?[]:undefined,bindings:{mark},budget:new Budget({stringLength:10})});
    await expect(execution).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();expect(mark).toHaveBeenCalledOnce();
  }
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,extensions:extension?[]:undefined,bindings:{mark},budget:new Budget({stringLength:20})}))
      .toMatchObject({ok:true,returnValue:7});
  expect(mark).toHaveBeenCalledOnce();
});

it.each(["data","method","get","set","prototype"])("retains computed %s definition and function names",async kind=>{
  const definitions:Record<string,string>={data:"[key]:shared",method:"[key](){return this.shared;}",get:"get [key](){return this.shared;}",set:"set [key](v){this.saved=v;}",prototype:"[key]:shared"};
  const source=`prefix();let log='';const shared={},symbol=${kind==="prototype"?"'__proto__'":"Symbol('k')"};
    const key={get [Symbol.toPrimitive](){log+='g';mark(1);return function(hint){log+=hint;mark(2);return symbol;};}};
    const result={shared,...{before:shared},${definitions[kind]}};
    ${kind==="set"?"result[symbol]=shared;":""}
    const descriptor=Object.getOwnPropertyDescriptor(result,symbol);
    return {log,alias:${kind==="method"?"result[symbol]()":kind==="set"?"result.saved":"result[symbol]"}===shared&&result.before===shared,
      own:Object.hasOwn(result,symbol),prototype:Object.getPrototypeOf(result)===Object.prototype,
      name:${kind==="method"?"result[symbol].name":kind==="get"||kind==="set"?`descriptor.${kind}.name`:"''"}};`;
  const expected={ok:true,returnValue:{log:"gstring",alias:true,own:true,prototype:true,name:kind==="method"?"[k]":kind==="get"?"get [k]":kind==="set"?"set [k]":""}};
  let snapshot:RunSnapshot|undefined,prefixes=0;
  for(const point of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{prefix:()=>{prefixes++;},
      mark:declareHostOperation((n:number)=>{if(n<point)throw Error("Repeated key coercion");if(n===point)entered.resolve();},"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw Error("Missing key checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings:{prefix:()=>{throw Error("Repeated prefix");},mark:()=>{throw Error("Repeated key coercion");}}})).toMatchObject(expected);
  expect(prefixes).toBe(1);
});

it.each([false,true])("retains duplicate keys and proxy coercion across execution slices (extension=%s)",async extension=>{
  const source=`let log='';const shared={};const key=new Proxy({toString(){log+='t';return {};},valueOf(){log+='v';return 'x';}},
    {get(t,k,r){log+='g';return Reflect.get(t,k,r);}});
    function value(n){log+=n;return n===2?shared:0;}
    const object={x:value(1),[key]:value(2),...{z:shared}};return {log,alias:object.x===shared&&object.z===shared};`;
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<130;slice++){
    const execution=run(source,{snapshot,extensions:extension?[]:undefined,budget:new Budget({maxSteps:3})});
    try{result=await execution;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:{log:"1ggtgv2",alias:true}});
});

it("preserves abrupt computed key completion before evaluating the value",async()=>{
  const source="const reason={},key={toString(){mark();throw reason;}};try{const value={[key]:unexpected()};}catch(e){return e===reason;}";
  const entered=Promise.withResolvers<void>();const unexpected=vi.fn();
  const execution=run(source,{bindings:{unexpected,mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot:RunSnapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:true});}
  expect(await run(source,{snapshot,bindings:{unexpected,mark:()=>{throw Error("Repeated key coercion");}}})).toMatchObject({ok:true,returnValue:true});
  expect(unexpected).not.toHaveBeenCalled();
});

it("rejects invalid computed object key positions and saved calls",async()=>{
  const {restore}=await import("./restore.js");
  const source="const key={toString(){mark();return 'x';}};const object={first:1,[key]:2,...{tail:3}};return object.x;";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot:RunSnapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:2});}
  for(const mutation of ["phase","static key","spread","index","key","primitive","conversion","current","call frame"]){
    const wire=structuredClone(snapshot);
    const owner=Object.values(wire.heap!).find((node:any)=>Object.values(node.expressionStates??{}).some((entry:any)=>entry.kind==="object"&&entry.conversion!==undefined)) as any;
    const progress=Object.values(owner.expressionStates).find((entry:any)=>entry.kind==="object") as any;
    if(mutation==="phase")delete progress.phase;
    else if(mutation==="static key")progress.index=0;
    else if(mutation==="spread")progress.index=2;
    else if(mutation==="index")progress.index=20;
    else if(mutation==="key")delete progress.key;
    else if(mutation==="primitive")progress.key=1;
    else if(mutation==="conversion")delete progress.conversion;
    else if(mutation==="current")progress.current=progress.key;
    else delete progress.call.frame;
    expect(()=>restore(wire,{source}),mutation).toThrow();
  }
});
