import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it.each(['iso8601','gregory'])("retains %s year input across successive checkpoints",async calendar=>{
  const source=`const log=[],input={get era(){delete input.era;log.push(1);mark(1);return {toString(){log.push(2);mark(2);return 'ce'}}},
    get eraYear(){delete input.eraYear;log.push(3);mark(3);return {valueOf(){log.push(4);mark(4);return 2024}}},
    get year(){delete input.year;log.push(5);mark(5);return ${calendar==='gregory'?'undefined':"{valueOf(){log.push(6);mark(6);return 2024}}"}}};
    const date=new Temporal.PlainMonthDay(2,29,'${calendar}').toPlainDate(input);return [date.year,date.month,date.day,date.calendarId,date instanceof Temporal.PlainDate,log]`;
  const stops=calendar==='gregory'?[1,2,3,4,5]:[5,6],expected={ok:true,returnValue:[2024,2,29,calendar,true,stops]};let snapshot;
  for(const stop of stops){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error('Repeated year hook');if(n===stop)entered.resolve();
    },'re-issue')}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error('Completed before year hook')})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated year hook')},'re-issue')}})).toMatchObject(expected);
});

it.each([
  {value:'2023.9',expected:28},{value:'undefined',expected:'TypeError'},
  {value:'Infinity',expected:'RangeError'},{value:'NaN',expected:'RangeError'},
  {value:'Symbol()',expected:'TypeError'},{value:'2024n',expected:'TypeError'},
  {value:'reason',expected:'same'}
])("preserves year $value semantics across restore",async({value,expected:day})=>{
  const source=`const reason={},log=[];let result;try{result=new Temporal.PlainMonthDay(2,29).toPlainDate({
    get year(){log.push(1);mark();${value==='reason'?'throw reason':`return ${value}`}}}).day}
    catch(error){result=error===reason?'same':error.name}return [result,log]`;
  const expected={ok:true,returnValue:[day,[1]]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error('Completed before year getter')})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated year getter')},'re-issue')}})).toMatchObject(expected);
});

it("advances date creation through small budget slices",async()=>{
  const source=`const receiver=new Temporal.PlainMonthDay(2,29,'gregory');let calls=0;await 0;
    const date=receiver.toPlainDate({get era(){calls++;return {toString(){calls++;return 'ce'}}},get eraYear(){calls++;return {valueOf(){calls++;return 2024}}}});return [date.day,calls,date instanceof Temporal.PlainDate]`;
  const expected={ok:true,returnValue:[29,4,true]},initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it("retains era conversion after string admission fails",async()=>{
  const source=`let calls=0;try{new Temporal.PlainMonthDay(2,29,'gregory').toPlainDate({eraYear:2024,era:{toString(){calls++;return 10n**100n}}})}
    catch(error){return [error.name,calls]}`;
  const task=run(source,{budget:new Budget({stringLength:64})});await expect(task).rejects.toMatchObject({budget:'stringLength'});
  const snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:['RangeError',1]});
});

it("validates saved year conversion progress",async()=>{
  const source=`return new Temporal.PlainMonthDay(2,29).toPlainDate({year:{valueOf(){mark();return 2024}}}).day`;
  const entered=Promise.withResolvers<void>(),bindings={mark:declareHostOperation(()=>entered.resolve(),'re-issue')},task=run(source,{bindings});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error('Completed before year conversion')})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:29});}
  for(const change of ['phase','index','missing field','missing conversion','cursor','result','extra fields']){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Temporal.PlainMonthDay.toPlainDate')!;
    const state=heap[frame.state.id].entries,field=heap[state.field.id].entries;
    if(change==='phase')state.phase='date';
    if(change==='index')state.index=99;
    if(change==='missing field')delete state.field;
    if(change==='missing conversion')delete field.conversion;
    if(change==='cursor')field.cursor=-1;
    if(change==='result')state.result='created';
    if(change==='extra fields')state.extra=state.field;
    await expect(run(source,{snapshot:invalid,bindings}),change).rejects.toMatchObject({name:'SnapshotValidationError'});
  }
});
