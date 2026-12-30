import {expect,it} from "vitest";
import {Budget,createRealm,declareHostOperation,dump,run} from "./index.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";

it.each(["from","with"])("resumes PlainTime.%s field and option conversion",async method=>{
  const source=`const log=[];const base=Temporal.PlainTime.from("12:34:56");
    const result=${method==="from"?'Temporal.PlainTime.from':'base.with'}({
      get hour(){log.push("hour");mark(1);return {valueOf(){log.push("number");mark(2);return 7}}}
    },{get overflow(){log.push("overflow");mark(3);return {toString(){log.push("string");mark(4);return "reject"}}}});
    return [result.hour,result.minute,Object.getPrototypeOf(result)===Temporal.PlainTime.prototype,log];`;
  const expected={ok:true,returnValue:[7,method==="from"?0:34,true,["hour","number","overflow","string"]]};
  let snapshot;
  for(let stop=1;stop<=4;stop++) {
    const entered=Promise.withResolvers<void>();
    const original=run(source,{snapshot,bindings:{mark:declareHostOperation((index:number)=>{
      if(index<stop)throw new Error("Repeated time input hook");
      if(index===stop)entered.resolve();
    },"re-issue")}});
    await entered.promise;
    try{await original.pause();snapshot=JSON.parse(await dump(original));}
    finally{original.resume();expect(await original).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated time input hook");
  },"re-issue")}})).toMatchObject(expected);
});

it.each([
  'Temporal.PlainTime.from("07:08:09.123456789")',
  'Temporal.PlainDateTime.from("2000-01-01T07:08:09.123456789")',
  'Temporal.ZonedDateTime.from("2000-01-01T07:08:09.123456789[UTC]")',
  '"07:08:09.123456789"'
])("retains PlainTime slots from %s before reading options",async input=>{
  const source=`return Temporal.PlainTime.from(${input},{get overflow(){mark();return "constrain"}}).toString();`;
  const expected={ok:true,returnValue:"07:08:09.123456789"};
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated options read");
  },"re-issue")}})).toMatchObject(expected);
  for(const change of ["calendar","index","numeric slot","missing options","normalized calendar","result"]) {
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="Temporal.PlainTime.from");
    const progress=heap[frame.state.id].entries;
    if(change==="calendar")progress.phase="calendar";
    if(change==="index")progress.index=1;
    if(change==="numeric slot")heap[progress.fields.id].entries.hour="7";
    if(change==="missing options"){progress.phase="compute";delete progress.settings;delete progress.field;}
    if(change==="normalized calendar")heap[progress.normalized.id].entries.calendar="iso8601";
    if(change==="result")progress.result="07:08:09";
    expect(()=>restore(invalid,{source,bindings:{mark:()=>{}}}),change).toThrow(SnapshotValidationError);
  }
});

it.each(["from","with"])("preserves nested PlainTime.%s conversion and thrown identity",async method=>{
  const source=`const failure={};const base=Temporal.PlainTime.from("12:34");let nested;
    try{${method==="from"?'Temporal.PlainTime.from':'base.with'}({get hour(){
      nested=Temporal.PlainTime.from({get hour(){mark();return 7}});throw failure;
    }});}catch(error){return [error===failure,nested.hour]}`;
  const expected={ok:true,returnValue:[true,7]};
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject(expected);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested getter")},"re-issue")}})).toMatchObject(expected);
});

it("keeps partial PlainTime validation before field reads across restore",async()=>{
  const source=`let called=false;try{Temporal.PlainTime.from("12:34").with({
    get calendar(){mark();return "iso8601"},get hour(){called=true;return 7}
  });}catch(e){return [e instanceof TypeError,called]}`;
  const expected={ok:true,returnValue:[true,false]};
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject(expected);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated partial validation")},"re-issue")}})).toMatchObject(expected);
});

it("resumes PlainTime conversion in a persistent realm",async()=>{
  const realm=createRealm({budget:new Budget({maxSteps:60})});
  let snapshot;
  try {
    await expect(realm.evaluate(`globalThis.calls=0;globalThis.result=Temporal.PlainTime.from({get hour(){calls++;for(let i=0;i<30;i++){}return 7}});`)).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  } finally {await realm.close();}
  for(let cycle=0;cycle<2;cycle++) {
    const restored=createRealm({snapshot});
    try {expect(await restored.evaluate("return [calls,result.hour,Object.getPrototypeOf(result)===Temporal.PlainTime.prototype];"))
      .toMatchObject({ok:true,returnValue:[1,7,true]});}
    finally {await restored.close();}
  }
});

it.each(["fields","string","with"])("advances PlainTime %s through small step slices",async kind=>{
  const source=`let calls=0;const base=Temporal.PlainTime.from("12:34:56");await 0;
    const result=${kind==="with"?'base.with':'Temporal.PlainTime.from'}(${kind==="string"?'"07:08:09"':'{get hour(){calls++;return {valueOf(){calls++;return 7}}}}'},
      {get overflow(){calls++;return "reject"}});return [result.hour,result.minute,calls];`;
  const expected={ok:true,returnValue:[7,kind==="with"?34:kind==="string"?8:0,kind==="string"?1:3]};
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
