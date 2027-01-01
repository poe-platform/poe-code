import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it("retains day lookup and conversion across successive checkpoints",async()=>{
  const source=`const log=[],input={get day(){delete input.day;log.push(1);mark(1);
    return {valueOf(){log.push(2);mark(2);return 29}}}};
    const date=new Temporal.PlainYearMonth(2024,2,"gregory").toPlainDate(input);
    return [date.year,date.month,date.day,date.calendarId,date instanceof Temporal.PlainDate,log,Object.hasOwn(input,"day")]`;
  const expected={ok:true,returnValue:[2024,2,29,"gregory",true,[1,2],false]};let snapshot;
  for(const stop of [1,2]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated day hook");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before day hook")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated day hook")},"re-issue")}})).toMatchObject(expected);
});

it.each([
  {value:'"31.9"',expected:29},{value:"1",expected:1},{value:"undefined",expected:"TypeError"},
  {value:"0",expected:"RangeError"},{value:"-1",expected:"RangeError"},{value:"NaN",expected:"RangeError"},
  {value:"Infinity",expected:"RangeError"},{value:"1n",expected:"TypeError"},{value:"Symbol()",expected:"TypeError"},
  {value:"reason",expected:"same"}
])("preserves day $value semantics across restore",async({value,expected:day})=>{
  const source=`const reason={},log=[];let result;try{result=new Temporal.PlainYearMonth(2024,2).toPlainDate({
    get day(){log.push(1);mark();${value==="reason"?'throw reason':`return ${value}`}}}).day}
    catch(error){result=error===reason?"same":error.name}return [result,log]`;
  const expected={ok:true,returnValue:[day,[1]]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before day getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated day getter")},"re-issue")}})).toMatchObject(expected);
});

it("advances date creation through small budget slices",async()=>{
  const source=`const receiver=new Temporal.PlainYearMonth(2024,2);let calls=0;await 0;
    const date=receiver.toPlainDate({get day(){calls++;return {valueOf(){calls++;return 31}}}});return [date.day,calls,date instanceof Temporal.PlainDate]`;
  const expected={ok:true,returnValue:[29,2,true]},initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it("validates saved day conversion progress",async()=>{
  const source=`return new Temporal.PlainYearMonth(2024,2).toPlainDate({day:{valueOf(){mark();return 29}}}).day`;
  const entered=Promise.withResolvers<void>(),bindings={mark:declareHostOperation(()=>entered.resolve(),"re-issue")},task=run(source,{bindings});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before day conversion")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:29});}
  for(const change of ["phase","missing field","missing conversion","cursor","result","extra fields"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="Temporal.PlainYearMonth.toPlainDate")!;
    const state=heap[frame.state.id].entries,field=heap[state.field.id].entries;
    if(change==="phase")state.phase="date";
    if(change==="missing field")delete state.field;
    if(change==="missing conversion")delete field.conversion;
    if(change==="cursor")field.cursor=-1;
    if(change==="result")state.result="created";
    if(change==="extra fields")state.normalized=state.field;
    await expect(run(source,{snapshot:invalid,bindings}),change).rejects.toMatchObject({name:"SnapshotValidationError"});
  }
});
