import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it("retains date formatting getter and coercion across checkpoints",async()=>{
  const source=`const log=[],text=new Temporal.PlainYearMonth(2026,1).toString({
    get calendarName(){log.push(1);mark(1);return {toString(){log.push(2);mark(2);return "always"}}}});return [text,log]`;
  const expected={ok:true,returnValue:["2026-01-01[u-ca=iso8601]",[1,2]]};let snapshot;
  for(const stop of [1,2]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated formatting hook");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before formatting hook")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated formatting hook")},"re-issue")}})).toMatchObject(expected);
});

it("advances date formatting options through tiny slices",async()=>{
  const source=`const receiver=new Temporal.PlainYearMonth(2026,1);let calls=0;await 0;
    const text=receiver.toString({get calendarName(){calls++;return {toString(){calls++;return "always"}}}});return [text,calls]`;
  const expected={ok:true,returnValue:["2026-01-01[u-ca=iso8601]",2]},initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["toString","toJSON"])("retains date %s output across string admission recovery",async method=>{
  const source=`const value=new Temporal.PlainYearMonth(2026,1,"gregory");await 0;return value.${method}()`;
  const task=run(source,{budget:new Budget({stringLength:16})});await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:"2026-01-01[u-ca=gregory]"});
});

it.each(["auto","always","never","critical","abrupt","invalid","symbol"])("preserves %s date calendar display after restore",async mode=>{
  const source=`const reason={};let calls=0,result;try{result=new Temporal.PlainYearMonth(2026,1,"gregory").toString({
    get calendarName(){calls++;mark();${mode==="abrupt"?'throw reason':mode==="symbol"?'return Symbol()':`return ${JSON.stringify(mode)}`}}})}
    catch(error){result=error===reason?"same":error.name}return [result,calls]`;
  const expected={ok:true,returnValue:[mode==="abrupt"?"same":mode==="invalid"?"RangeError":mode==="symbol"?"TypeError":
    `2026-01-01${mode==="never"?'':mode==="critical"?'[!u-ca=gregory]':'[u-ca=gregory]'}`,1]};
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before calendar display getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated calendar display getter")},"re-issue")}})).toMatchObject(expected);
});

it("retains nested date formatters across restore",async()=>{
  const source=`let calls=0;const text=new Temporal.PlainYearMonth(2026,1).toString({get calendarName(){calls++;
    const text=new Temporal.PlainYearMonth(2000,1).toString({get calendarName(){calls++;mark();return "always"}});return text.length?"never":"auto"}});return [text,calls]`;
  const expected={ok:true,returnValue:["2026-01",2]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before nested format")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested format")},"re-issue")}})).toMatchObject(expected);
});

it("retains calendar display conversion after string admission fails",async()=>{
  const source=`let calls=0;try{new Temporal.PlainYearMonth(2026,1).toString({calendarName:{toString(){calls++;return 10n**100n}}})}
    catch(error){return [error.name,calls]}`;
  const task=run(source,{budget:new Budget({stringLength:64})});await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:["RangeError",1]});
});

it("ignores toJSON arguments across output admission recovery",async()=>{
  const source=`const value=new Temporal.PlainYearMonth(2026,1,"gregory");await 0;
    return value.toJSON({get calendarName(){throw new Error("Unexpected option")}})`;
  const task=run(source,{budget:new Budget({stringLength:16})});await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:"2026-01-01[u-ca=gregory]"});
});

it("validates saved date formatting progress",async()=>{
  const source=`return new Temporal.PlainYearMonth(2026,1).toString({calendarName:{toString(){mark();return "always"}}})`;
  const entered=Promise.withResolvers<void>(),bindings={mark:declareHostOperation(()=>entered.resolve(),"re-issue")},task=run(source,{bindings});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before format conversion")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:"2026-01-01[u-ca=iso8601]"});}
  for(const change of ["phase","missing field","missing conversion","cursor","result","extra fields"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="Temporal.PlainYearMonth.toString")!;
    const state=heap[frame.state.id].entries,field=heap[state.field.id].entries;
    if(change==="phase")state.phase="format";
    if(change==="missing field")delete state.field;
    if(change==="missing conversion")delete field.conversion;
    if(change==="cursor")field.cursor=-1;
    if(change==="result")state.result="formatted";
    if(change==="extra fields")state.normalized=state.field;
    await expect(run(source,{snapshot:invalid,bindings}),change).rejects.toMatchObject({name:"SnapshotValidationError"});
  }
});
