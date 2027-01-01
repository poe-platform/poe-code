import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it("retains calendar and day input progress through successive equality checkpoints",async()=>{
  const source=`const log=[],input={get calendar(){delete input.calendar;log.push(1);mark(1);return 'gregory'},
    get day(){delete input.day;log.push(2);mark(2);return {valueOf(){log.push(3);mark(3);return 29}}},
    get monthCode(){delete input.monthCode;log.push(4);mark(4);return 'M02'}};
    return [new Temporal.PlainMonthDay(2,29,'gregory').equals(input),log]`;
  const expected={ok:true,returnValue:[true,[1,2,3,4]]};let snapshot;
  for(const stop of [1,2,3,4]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated equality hook");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before equality hook")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated equality hook")},"re-issue")}})).toMatchObject(expected);
});

it.each(["'02-29'","{day:29,monthCode:'M02'}"])("advances equality input %s through one-step slices",async input=>{
  const source=`const receiver=new Temporal.PlainMonthDay(2,29);await 0;return receiver.equals(${input})`;
  const expected={ok:true,returnValue:true},initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["getter","conversion"])("preserves abrupt equality %s completion",async position=>{
  const source=`const reason={},log=[];try{new Temporal.PlainMonthDay(2,29).equals({
    get day(){log.push('day');${position==='getter'?'mark();throw reason':"return {valueOf(){mark();throw reason}}"}},
    get monthCode(){log.push('unexpected');return 'M02'}})}catch(error){return [error===reason,log]}`;
  const expected={ok:true,returnValue:[true,['day']]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before abrupt hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated abrupt hook")},"re-issue")}})).toMatchObject(expected);
});

it("retains nested equality input readers",async()=>{
  const source=`let calls=0;const receiver=new Temporal.PlainMonthDay(2,29);const result=receiver.equals({get day(){calls++;
    return receiver.equals({get day(){calls++;mark();return 29},monthCode:'M02'})?29:1},monthCode:'M02'});return [result,calls]`;
  const expected={ok:true,returnValue:[true,2]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before nested hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested hook")},"re-issue")}})).toMatchObject(expected);
});

it("retains equality era conversion after string admission fails",async()=>{
  const source=`let calls=0;const input={calendar:'gregory',day:29,month:2,eraYear:2000,era:{toString(){calls++;return 10n**100n}}};
    try{new Temporal.PlainMonthDay(2,29).equals(input)}catch(error){return [error.name,calls]}`;
  const task=run(source,{budget:new Budget({stringLength:64})});await expect(task).rejects.toMatchObject({budget:'stringLength'});
  const snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:['RangeError',1]});
});

it("validates active equality input progress",async()=>{
  const source=`return new Temporal.PlainMonthDay(2,29).equals({day:{valueOf(){mark();return 29}},monthCode:'M02'})`;
  const entered=Promise.withResolvers<void>(),bindings={mark:declareHostOperation(()=>entered.resolve(),"re-issue")},task=run(source,{bindings});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before equality conversion")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:true});}
  for(const change of ['phase','index','cursor','result']){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Temporal.PlainMonthDay.equals')!;
    const state=heap[frame.state.id].entries;
    if(change==='phase')state.phase='done';
    if(change==='index')state.index=99;
    if(change==='cursor')state.cursor=-1;
    if(change==='result')state.result=true;
    await expect(run(source,{snapshot:invalid,bindings}),change).rejects.toMatchObject({name:'SnapshotValidationError'});
  }
});
