import {expect,it,vi} from "vitest";
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([false,true])("retains computed pattern key conversion across budget recovery (extension=%s)",async extension=>{
  const source='const key={toString(){mark();return "a".repeat(20);}};const {[key]:x}={};return x;';
  const mark=vi.fn();let snapshot:RunSnapshot|undefined;
  for(let cycle=0;cycle<2;cycle++){
    const execution=run(source,{snapshot,extensions:extension?[]:undefined,bindings:{mark},budget:new Budget({stringLength:10})});
    await expect(execution).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();expect(mark).toHaveBeenCalledOnce();
  }
  expect(await run(source,{snapshot,extensions:extension?[]:undefined,bindings:{mark},budget:new Budget({stringLength:30})}))
    .toMatchObject({ok:true,returnValue:undefined});
  expect(mark).toHaveBeenCalledOnce();
});

it.each([false,true])("retains a completed key coercion before string admission (extension=%s)",async extension=>{
  const source='const key={toString(){mark();return 1234567890123;}};const {[key]:x}= {1234567890123:7};return x;';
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

it.each(["exotic","fallback","proxy","throw"])("retains %s key coercion and its receiver",async kind=>{
  const conversions:Record<string,string>={
    exotic:"get [Symbol.toPrimitive](){log+='g';mark(1);return function(hint){log+=hint;mark(2);return symbol;};}",
    fallback:"toString(){log+='t';mark(1);return {};},valueOf(){log+='v';mark(2);return symbol;}",
    proxy:"get toString(){log+='t';mark(1);return function(){log+='v';mark(2);return symbol;};}",
    throw:"toString(){log+='t';mark(1);throw reason;}"
  };
  const source=`prefix();let log='';const symbol=Symbol('k'),shared={},reason={};
    let key={${conversions[kind]}};${kind==="proxy"?"key=new Proxy(key,{get(t,k,r){return Reflect.get(t,k,r);}});":""}
    function evaluated(){log+='e';prepared();return key;}
    function target(){log+='r';prepared();return destination;}
    const destination={},input={[symbol]:shared,z:shared};
    try{({[evaluated()]:target().x,...destination.rest}=input);return {log,alias:destination.x===shared&&destination.rest.z===shared,excluded:!Object.hasOwn(destination.rest,symbol)};}
    catch(error){return {log,same:error===reason};}`;
  const expected={ok:true,returnValue:kind==="throw"?{log:"et",same:true}:{log:kind==="exotic"?"egstringr":"etvr",alias:true,excluded:true}};
  let snapshot:RunSnapshot|undefined;let prefixes=0,prepared=0;
  for(const point of kind==="throw"?[1]:[1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{prefix:()=>{prefixes++;},prepared:()=>{prepared++;},
      mark:declareHostOperation((n:number)=>{if(n<point)throw Error("Repeated conversion");if(n===point)entered.resolve();},"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw Error("Missing conversion checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++){
    expect(await run(source,{snapshot,bindings:{prefix:()=>{throw Error("Repeated prefix");},prepared:()=>{},mark:()=>{throw Error("Repeated conversion");}}}))
      .toMatchObject(expected);
  }
  expect(prefixes).toBe(1);expect(prepared).toBe(kind==="throw"?1:3);
});

it("rejects mismatched computed key conversion state",async()=>{
  const {restore}=await import("./restore.js");
  const source="const key={toString(){mark();return 'x';}};const {[key]:x,y}={x:1};return x;";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot:RunSnapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:1});}
  for(const mutation of ["phase","index","static key","conversion","hook phase","property","call frame","primitive"]){
    const wire=structuredClone(snapshot);
    const owner=Object.values(wire.heap!).find((node:any)=>Object.values(node.expressionStates??{}).some((entry:any)=>entry.kind==="object-pattern"&&entry.conversion!==undefined)) as any;
    const progress=Object.values(owner.expressionStates).find((entry:any)=>entry.kind==="object-pattern") as any;
    if(mutation==="phase")progress.phase="binding";
    else if(mutation==="index")progress.index=20;
    else if(mutation==="static key")progress.index=1;
    else if(mutation==="conversion")delete progress.conversion;
    else if(mutation==="hook phase")progress.conversion.phase="finished";
    else if(mutation==="property")progress.property={kind:"undefined"};
    else if(mutation==="primitive")progress.key=1;
    else delete progress.call.frame;
    expect(()=>restore(wire,{source}),mutation).toThrow();
  }
});

it.each([false,true])("retains proxy key coercion across execution slices (extension=%s)",async extension=>{
  const source=`let log='';const symbol=Symbol(),shared={};const key=new Proxy({
    get [Symbol.toPrimitive](){log+='g';return function(hint){log+=hint;return symbol;};}
  },{get(t,k,r){log+='t';return Reflect.get(t,k,r);}});
  function computed(){log+='e';return key;}
  const {[computed()]:x,...rest}={[symbol]:shared,z:shared};
  return {log,alias:x===shared&&rest.z===shared,excluded:!Object.hasOwn(rest,symbol)};`;
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<100;slice++){
    const execution=run(source,{snapshot,extensions:extension?[]:undefined,budget:new Budget({maxSteps:3})});
    try{result=await execution;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:{log:"etgstring",alias:true,excluded:true}});
});
