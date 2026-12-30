import {expect,it,vi} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

const cases=[
  ["PlainTime","new Temporal.PlainTime(12,34,56)"],
  ["PlainDate","new Temporal.PlainDate(2024,2,29)"],
  ["PlainDateTime","new Temporal.PlainDateTime(2024,2,29,12,34,56)"],
  ["PlainMonthDay","new Temporal.PlainMonthDay(2,29)"],
  ["PlainYearMonth","new Temporal.PlainYearMonth(2024,2)"],
  ["ZonedDateTime",'new Temporal.ZonedDateTime(0n,"UTC")']
] as const;

it.each(cases)("retains %s locale and option hooks across checkpoints",async(_kind,receiver)=>{
  const option='get calendar(){mark(2);return "iso8601"}';
  const source=`return (${receiver}).toLocaleString({get length(){mark(1);return 1},0:"en"},{${option}})`;
  const expected=await run(source,{bindings:{mark:()=>{}}});expect(expected.ok).toBe(true);let snapshot;
  for(const stop of [1,2]){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated Temporal locale hook");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before requested hook")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:expected.returnValue});}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated hook")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected.returnValue});
});

it.each(cases)("advances %s locale formatting through small step slices",async(_kind,receiver)=>{
  const options='{calendar:"iso8601"}';
  const source=`const value=${receiver};await 0;return value.toLocaleString("en",${options})`;
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;const expected=await initial;expect(expected.ok).toBe(true);
  for(let slice=0;slice<160;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected.returnValue});
});

it.each(cases)("retains completed %s locale output through string admission",async(kind,receiver)=>{
  const options=kind==="PlainTime"?'timeStyle:"full"':kind==="PlainMonthDay"?'month:"long",day:"numeric"':kind==="PlainYearMonth"?'month:"long",year:"numeric"':'dateStyle:"full"';
  const source=`return (${receiver}).toLocaleString("en",{get calendar(){mark();return "iso8601"},${options}})`;
  const expected=await run(source,{bindings:{mark:()=>{}}});expect(expected.ok).toBe(true);
  const stringLength=(expected.returnValue as string).length-1;expect(stringLength).toBeGreaterThanOrEqual(8);
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected.returnValue});
  expect(mark).toHaveBeenCalledOnce();
  const frame=Object.values(snapshot.heap as Record<string,any>).find(node=>node.kind==="reflection-frame"&&node.operation===`Temporal.${kind}.toLocaleString`) as any;
  const state=snapshot.heap[frame.state.id].entries;expect(state.phase).toBe("result");delete state.result;
  await expect(run(source,{snapshot,bindings:{mark}})).rejects.toMatchObject({name:"SnapshotValidationError"});
});
