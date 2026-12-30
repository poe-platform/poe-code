import {expect,it,vi} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it.each(["Temporal.Duration","Intl.DurationFormat"])("retains %s locale and option reads across checkpoints",async kind=>{
  const locales=`{get length(){mark(1);return 1},0:"en"}`;
  const options=`{get style(){mark(2);return "long"},get hours(){mark(3);return {toString(){mark(4);return "long"}}},get fractionalDigits(){mark(5);return {valueOf(){mark(6);return 2}}}}`;
  const source=kind==="Temporal.Duration"?`return new Temporal.Duration(0,0,0,0,1,2,3).toLocaleString(${locales},${options})`:
    `return new Intl.DurationFormat(${locales},${options}).resolvedOptions().style`;
  const expected=await run(source,{bindings:{mark:()=>{}}});expect(expected.ok).toBe(true);let snapshot;
  for(const stop of [1,2,3,4,5,6]){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated duration option hook");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before requested hook")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:expected.returnValue});}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated hook")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected.returnValue});
});

it.each([
  ["locale",5,`return new Temporal.Duration(0,0,0,0,1).toLocaleString("en",{get style(){mark();return "long"}})`],
  ["format",5,`return new Intl.DurationFormat("en",{get style(){mark();return "long"}}).format({hours:1})`],
  ["parts",8,`return new Intl.DurationFormat("en",{get style(){mark();return "digital"},fractionalDigits:9}).formatToParts({nanoseconds:1})`]
] as const)("retains duration %s output at string admission",async(_kind,stringLength,source)=>{
  const expected=await run(source,{bindings:{mark:()=>{}}});expect(expected.ok).toBe(true);
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected.returnValue});
  expect(mark).toHaveBeenCalledOnce();
});

it("retains a negative-zero fractional digit option through formatting slices",async()=>{
  const source=`const value=new Temporal.Duration(0,0,0,0,1);await 0;return value.toLocaleString("en",{fractionalDigits:-0})`;
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;const expected=await initial;expect(expected.ok).toBe(true);
  for(let slice=0;slice<160;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected.returnValue});
});

it("retains a custom DurationFormat prototype lookup before options",async()=>{
  const source=`const prototype={};const target=new Proxy(function(){},{get(t,key){if(key==="prototype"){mark(1);return prototype}return Reflect.get(t,key)}});
    const value=Reflect.construct(Intl.DurationFormat,["en",{get style(){mark(2);return "long"}}],target);
    return [Object.getPrototypeOf(value)===prototype,Intl.DurationFormat.prototype.resolvedOptions.call(value).style]`;
  const expected={ok:true,returnValue:[true,"long"]};let snapshot;
  for(const stop of [1,2]){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated prototype lookup");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before requested hook")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated hook")},"re-issue")}})).toMatchObject(expected);
});

it.each(["locale","option"])("retains Duration %s primitives before string admission",async position=>{
  for(const constructor of [false,true]){
    const hook=`{toString(){mark();return 10n**90n}}`;
    const locales=position==="locale"?`[${hook}]`:'"en"',options=position==="option"?`{numberingSystem:${hook}}`:'{}';
    const source=`try{${constructor?`new Intl.DurationFormat(${locales},${options})`:`new Temporal.Duration().toLocaleString(${locales},${options})`}}catch(error){return error.name}`;
    const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:"RangeError"});
    expect(mark).toHaveBeenCalledOnce();
  }
});

it.each(["format","formatToParts"])("retains DurationFormat.%s field coercion and abrupt identity",async method=>{
  const source=`const reason={};try{return new Intl.DurationFormat("en").${method}({
    get seconds(){mark(1);return {valueOf(){mark(2);throw reason}}},get weeks(){throw new Error("Unexpected later read")}
  })}catch(error){return error===reason}`;
  let snapshot;
  for(const stop of [1,2]){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated record read");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before requested hook")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));}
    finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:true});}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated hook")},"re-issue")}})).toMatchObject({ok:true,returnValue:true});
});

it.each(["format","formatToParts"])("retains DurationFormat.%s record reads across checkpoints",async method=>{
  const source=`return new Intl.DurationFormat("en",{style:"long"}).${method}({get seconds(){mark();return 3}})`;
  const expected=await run(source,{bindings:{mark:()=>{}}});expect(expected.ok).toBe(true);
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before requested hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:expected.returnValue});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated hook")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected.returnValue});
});

it.each([
  ["Temporal.Duration",`const value=new Temporal.Duration(0,0,0,0,1,2,3);await 0;return value.toLocaleString("en",{style:"long"})`],
  ["Intl.DurationFormat",`await 0;return new Intl.DurationFormat("en",{style:"long"}).resolvedOptions().style`],
  ["format",`const value=new Intl.DurationFormat("en",{style:"long"});await 0;return value.format({seconds:3})`],
  ["formatToParts",`const value=new Intl.DurationFormat("en",{style:"long"});await 0;return value.formatToParts({seconds:3})`]
])("advances %s through small step slices",async(_kind,source)=>{
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;const expected=await initial;expect(expected.ok).toBe(true);
  for(let slice=0;slice<240;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected.returnValue});
});
