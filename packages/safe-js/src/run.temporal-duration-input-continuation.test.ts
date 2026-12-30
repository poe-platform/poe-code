import {expect,it} from "vitest";
import {Budget,createRealm,declareHostOperation,dump,run} from "./index.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";

it.each(["from","with"])("preserves negative-zero fields while Duration.%s is suspended",async method=>{
  const source=`const base=Temporal.Duration.from("P1D");const result=${method==="from"?'Temporal.Duration.from':'base.with'}({
    days:-0,get hours(){mark();return 2}});return [result.days,Object.is(result.days,-0),result.hours]`;
  const expected={ok:true,returnValue:[0,false,2]};
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated duration getter");
  },"re-issue")}})).toMatchObject(expected);
});

it.each(["from","with"])("retains negative-zero Duration.%s fields through one-step slices",async method=>{
  const source=`const base=Temporal.Duration.from("P1D");await 0;const result=${method==="from"?'Temporal.Duration.from':'base.with'}({days:-0,hours:2});
    return [result.days,Object.is(result.days,-0),result.hours]`;
  const expected={ok:true,returnValue:[0,false,2]};
  const initial=run(source);
  let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<70;slice++) {
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  }
  expect(result).toMatchObject(expected);
});

it.each(["from","with"])("resumes Duration.%s through successive field conversions",async method=>{
  const source=`const log=[];const base=Temporal.Duration.from("P1DT2H");
    const result=${method==="from"?'Temporal.Duration.from':'base.with'}({
      get hours(){log.push("hours");mark(1);return {valueOf(){log.push("number");mark(2);return 7}}},
      get minutes(){log.push("minutes");mark(3);return 8}
    });return [result.days,result.hours,result.minutes,Object.getPrototypeOf(result)===Temporal.Duration.prototype,log];`;
  const expected={ok:true,returnValue:[method==="from"?0:1,7,8,true,["hours","number","minutes"]]};
  let snapshot;
  for(let stop=1;stop<=3;stop++) {
    const entered=Promise.withResolvers<void>();
    const original=run(source,{snapshot,bindings:{mark:declareHostOperation((index:number)=>{
      if(index<stop)throw new Error("Repeated duration input hook");
      if(index===stop)entered.resolve();
    },"re-issue")}});
    await entered.promise;
    try{await original.pause();snapshot=JSON.parse(await dump(original));}
    finally{original.resume();expect(await original).toMatchObject(expected);}
    if(stop===1)for(const change of ["phase","index","cursor","field","current","result","source"]) {
      const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
      const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation===`Temporal.Duration.${method}`);
      const progress=heap[frame.state.id].entries;
      if(change==="phase")progress.phase="options";
      if(change==="index")progress.index=99;
      if(change==="cursor")progress.cursor=1;
      if(change==="field")heap[progress.fields.id].entries.days="bad";
      if(change==="current")progress.current=7;
      if(change==="result")progress.result="done";
      if(change==="source")progress.source="P1D";
      expect(()=>restore(invalid,{source,bindings:{mark:()=>{}}}),change).toThrow(SnapshotValidationError);
    }
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated duration input hook");
  },"re-issue")}})).toMatchObject(expected);
});

it.each(["from","with"].flatMap(method=>["nested","throw","fraction","mixed signs"].map(kind=>({method,kind}))))(
  "preserves $method $kind duration conversion",async({method,kind})=>{
    const source=`const failure={},log=[];const base=Temporal.Duration.from("P1D");let result;
      try{result=${method==="from"?'Temporal.Duration.from':'base.with'}({
        get days(){log.push("days");return 1},
        get hours(){log.push("hours");return {valueOf(){log.push("number");
          ${kind==="nested"?'return Temporal.Duration.from({get hours(){mark();return 7}}).hours':
            'mark();'+(kind==="throw"?'throw failure':kind==="fraction"?'return 1.5':'return -7')}
        }}},get minutes(){log.push("minutes");return 0}
      });result=result.hours;}catch(error){result=error===failure?true:error.name}return [result,log]`;
    const expected={ok:true,returnValue:[kind==="nested"?7:kind==="throw"?true:"RangeError",
      ["days","hours","number",...(["nested","mixed signs"].includes(kind)?["minutes"]:[])]]};
    const entered=Promise.withResolvers<void>();
    const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
    await entered.promise;let snapshot;
    try{await original.pause();snapshot=JSON.parse(await dump(original));}
    finally{original.resume();expect(await original).toMatchObject(expected);}
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
      throw new Error("Repeated duration hook");
    },"re-issue")}})).toMatchObject(expected);
  }
);

it("resumes Duration input in a persistent realm",async()=>{
  const realm=createRealm({budget:new Budget({maxSteps:60})});
  let snapshot;
  try {
    await expect(realm.evaluate(`globalThis.calls=0;globalThis.result=Temporal.Duration.from({get hours(){calls++;for(let i=0;i<30;i++){}return 7}});`)).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  } finally {await realm.close();}
  for(let cycle=0;cycle<2;cycle++) {
    const restored=createRealm({snapshot});
    try{expect(await restored.evaluate("return [calls,result.hours,Object.getPrototypeOf(result)===Temporal.Duration.prototype];"))
      .toMatchObject({ok:true,returnValue:[1,7,true]});}
    finally{await restored.close();}
  }
});

it.each(["fields","string","with"])("advances Duration %s through small step slices",async kind=>{
  const source=`let calls=0;const base=Temporal.Duration.from("P1DT2H");await 0;
    const result=${kind==="with"?'base.with':'Temporal.Duration.from'}(${kind==="string"?'"P2DT3H"':'{get hours(){calls++;return {valueOf(){calls++;return 3}}}}'});
    return [result.days,result.hours,calls];`;
  const expected={ok:true,returnValue:[kind==="with"?1:kind==="string"?2:0,3,kind==="string"?0:2]};
  const initial=run(source);
  let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<45;slice++) {
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  }
  expect(result).toMatchObject(expected);
});
