import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it("retains Instant formatting option hooks across checkpoints",async()=>{
  const source=`const log=[],text=new Temporal.Instant(1500000000n).toString({
    get fractionalSecondDigits(){log.push(1);mark(1);return {toString(){log.push(2);mark(2);return "auto"}}},
    get roundingMode(){log.push(3);mark(3);return {toString(){log.push(4);mark(4);return "floor"}}},
    get smallestUnit(){log.push(5);mark(5);return {toString(){log.push(6);mark(6);return "seconds"}}},
    get timeZone(){log.push(7);mark(7);return "UTC"}});return [text,log]`;
  const expected={ok:true,returnValue:["1970-01-01T00:00:01+00:00",[1,2,3,4,5,6,7]]};let snapshot;
  for(const stop of [1,2,3,4,5,6,7]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated formatting hook");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before formatting hook")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated formatting hook")},"re-issue")}}))
    .toMatchObject(expected);
});

it("advances formatting options and time zone through tiny slices",async()=>{
  const source=`const receiver=new Temporal.Instant(1500000000n);let calls=0;await 0;
    const text=receiver.toString({get smallestUnit(){calls++;return {toString(){calls++;return "second"}}},timeZone:"UTC"});return [text,calls]`;
  const expected={ok:true,returnValue:["1970-01-01T00:00:01+00:00",2]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["toString","toJSON"])("retains %s output across string admission recovery",async method=>{
  const source=`const value=new Temporal.Instant(0n);await 0;return value.${method}()`;
  const expected={ok:true,returnValue:"1970-01-01T00:00:00Z"};
  const task=run(source,{budget:new Budget({stringLength:16})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,budget:new Budget({stringLength:64})})).toMatchObject(expected);
});

it("retains the expanded time zone across string admission recovery",async()=>{
  const source=`return new Temporal.Instant(0n).toString({timeZone:"+01"})`;
  const task=run(source,{budget:new Budget({stringLength:5})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,budget:new Budget({stringLength:64})})).toMatchObject({ok:true,returnValue:"1970-01-01T01:00:00+01:00"});
});

it.each(["abrupt","numeric-object","invalid-digits","invalid-mode","invalid-unit","category-unit","zone-object"])("preserves %s formatting errors and read order",async variant=>{
  const source=`const reason={},log=[];let result;try{new Temporal.Instant(0n).toString({
    get fractionalSecondDigits(){log.push(1);mark();${variant==="abrupt"?'throw reason':variant==="numeric-object"?'return {toString(){return 3}}':`return ${variant==="invalid-digits"?'10':'"auto"'}`}},
    get roundingMode(){log.push(2);return ${JSON.stringify(variant==="invalid-mode"?'bad':'trunc')}},
    get smallestUnit(){log.push(3);return ${JSON.stringify(variant==="invalid-unit"?'unknown':variant==="category-unit"?'hour':'second')}},
    get timeZone(){log.push(4);return ${variant==="zone-object"?'{toString(){log.push(5);return "UTC"}}':'"UTC"'}}})}
    catch(error){result=error===reason?"same":error.name}return [result,log]`;
  const expected={ok:true,returnValue:[variant==="abrupt"?"same":variant==="zone-object"?"TypeError":"RangeError",
    ["abrupt","numeric-object","invalid-digits"].includes(variant)?[1]:variant==="invalid-mode"?[1,2]:variant==="invalid-unit"?[1,2,3]:[1,2,3,4]]};
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before formatting getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated formatting getter")},"re-issue")}}))
    .toMatchObject(expected);
});

it("retains nested formatting readers across restore",async()=>{
  const source=`let calls=0;const text=new Temporal.Instant(1n).toString({get fractionalSecondDigits(){calls++;
    const nested=new Temporal.Instant(0n).toString({get smallestUnit(){calls++;mark();return "second"}});
    return nested.length?0:1}});return [text,calls]`;
  const expected={ok:true,returnValue:["1970-01-01T00:00:00Z",2]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before nested formatter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested formatter")},"re-issue")}}))
    .toMatchObject(expected);
});

it("retains negative-zero fractional digits across a later option checkpoint",async()=>{
  const source=`let calls=0;const text=new Temporal.Instant(1500000000n).toString({fractionalSecondDigits:-0,
    get roundingMode(){calls++;mark();return "trunc"}});return [text,calls]`;
  const expected={ok:true,returnValue:["1970-01-01T00:00:01Z",1]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before later option")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated later option")},"re-issue")}}))
    .toMatchObject(expected);
});
