import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it.each(["until","since"])("retains %s input and option conversions across checkpoints",async method=>{
  const source=`const log=[],value=new Temporal.ZonedDateTime(1767225600000000000n,"UTC").${method}({get hour(){log.push(1);mark(1);return 3},day:1,month:1,year:2026,timeZone:"UTC"},{
    get largestUnit(){log.push(2);mark(2);return {toString(){log.push(3);mark(3);return "hours"}}},
    get roundingIncrement(){log.push(4);mark(4);return {valueOf(){log.push(5);mark(5);return 2}}},
    get roundingMode(){log.push(6);mark(6);return {toString(){log.push(7);mark(7);return "floor"}}},
    get smallestUnit(){log.push(8);mark(8);return {toString(){log.push(9);mark(9);return "hours"}}}});
    return [value.hours,log]`;
  const expected={ok:true,returnValue:[method==="until"?2:-4,[1,2,3,4,5,6,7,8,9]]};let snapshot;
  for(const stop of [1,2,3,4,5,6,7,8,9]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated difference hook");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before difference hook")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated difference hook")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["until","since"].flatMap(method=>["string","object"].map(kind=>({method,kind}))))("advances $method $kind input and options through tiny slices",async ({method,kind})=>{
  const source=`const receiver=new Temporal.ZonedDateTime(1767225600000000000n,"UTC");let calls=0;await 0;const value=receiver.${method}(
    ${kind==="string"?'"2026-01-02T01:02:03Z[UTC]"':'{get day(){calls++;return 2},month:1,year:2026,timeZone:"UTC"}'},
    {get smallestUnit(){calls++;return {toString(){calls++;return "day"}}}});
    return [value.days,calls,Object.getPrototypeOf(value)===Temporal.Duration.prototype]`;
  const expected={ok:true,returnValue:[method==="until"?1:-1,kind==="string"?2:3,true]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["until","since"].flatMap(method=>["abrupt","unit","category","increment","smallest-auto"].map(variant=>({method,variant}))))(
  "preserves $method $variant completion and option order",async({method,variant})=>{
  const source=`const reason={},log=[];let result;try{new Temporal.ZonedDateTime(1767225600000000000n,"UTC").${method}(new Temporal.ZonedDateTime(1767312000000000000n,"UTC"),{
    get largestUnit(){log.push(1);mark();${variant==="abrupt"?'throw reason':`return ${JSON.stringify(variant==="unit"?'nonsense':variant==="category"?'hour':'day')}`}},
    get roundingIncrement(){log.push(2);return ${variant==="increment"?'0':'1'}},
    get roundingMode(){log.push(3);return "trunc"},get smallestUnit(){log.push(4);return ${JSON.stringify(variant==="smallest-auto"?'auto':'day')}}
  })}catch(error){result=error===reason?"same":error.name}return [result,log]`;
  const expected={ok:true,returnValue:[variant==="abrupt"?"same":"RangeError",variant==="abrupt" || variant==="unit"?[1]:variant==="increment"?[1,2]:[1,2,3,4]]};
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before difference option")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated difference option")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["until","since"])("retains nested %s option readers across restore",async method=>{
  const source=`let calls=0;const value=new Temporal.ZonedDateTime(1767225600000000000n,"UTC").${method}(new Temporal.ZonedDateTime(1767312000000000000n,"UTC"),{
    get largestUnit(){calls++;new Temporal.ZonedDateTime(1767225600000000000n,"UTC").until(new Temporal.ZonedDateTime(1767225600000000000n,"UTC"),{
      get smallestUnit(){calls++;mark();return "day"}});return "day"}});return [value.days,calls]`;
  const expected={ok:true,returnValue:[method==="until"?1:-1,2]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before nested difference")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested difference")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["until","since"].flatMap(method=>["input","options"].map(phase=>({method,phase}))))(
  "validates saved $method $phase progress",async({method,phase})=>{
  const source=`return new Temporal.ZonedDateTime(1767225600000000000n,"UTC").${method}(${phase==="input"?'{year:2026,month:1,timeZone:"UTC",day:{valueOf(){mark();return 2}}}':'new Temporal.ZonedDateTime(1767312000000000000n,"UTC")'},
    {smallestUnit:${phase==="options"?'{toString(){mark();return "day"}}':'"day"'}}).days`;
  const entered=Promise.withResolvers<void>(),bindings={mark:declareHostOperation(()=>entered.resolve(),"re-issue")},task=run(source,{bindings});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before saved operation")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:method==="until"?1:-1});}
  for(const change of ["phase","index","result","input phase","input result","input fields","lookup"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame" && node.operation===`Temporal.ZonedDateTime.${method}`)!;
    const state=heap[frame.state.id].entries,input=heap[state.input.id].entries;
    if(change==="phase")state.phase="skip-input";
    if(change==="index")state.index=100;
    if(change==="result")state.result="finished";
    if(change==="input phase")input.phase="init";
    if(change==="input result")input.result=frame.thisValue;
    if(change==="input fields")input.fields=state.normalized;
    if(change==="lookup")state.lookup=state.normalized;
    await expect(run(source,{snapshot:invalid,bindings}),change).rejects.toMatchObject({name:"SnapshotValidationError"});
  }
});

it.each(["until","since"])("rejects %s calendar mismatch before reading options",async method=>{
  const source=`const log=[];try{new Temporal.ZonedDateTime(1767225600000000000n,"UTC").${method}({calendar:"gregory",year:2026,month:1,timeZone:"UTC",
    get day(){log.push("day");mark();return 2}},{get largestUnit(){log.push("unexpected");return "day"}})}catch(error){return [error.name,log]}`;
  const expected={ok:true,returnValue:["RangeError",["day"]]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before input hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated input hook")},"re-issue")}})).toMatchObject(expected);
});

it.each(["until","since"].flatMap(method=>["input","options"].map(phase=>({method,phase}))))(
  "retains $method $phase conversion after string admission fails",async({method,phase})=>{
  const source=`let calls=0;try{new Temporal.ZonedDateTime(1767225600000000000n,"UTC","gregory").${method}(
    ${phase==="input"?'{calendar:"gregory",eraYear:2000,month:1,day:1,timeZone:"UTC",era:{toString(){calls++;return 10n**100n}}}':'new Temporal.ZonedDateTime(1767312000000000000n,"UTC","gregory")'},
    ${phase==="options"?'{largestUnit:{toString(){calls++;return 10n**100n}}}':'undefined'})}catch(error){return [error.name,calls]}`;
  const task=run(source,{budget:new Budget({stringLength:64})});await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:["RangeError",1]});
});

it.each(["until","since"].flatMap(method=>["day","hour"].map(unit=>({method,unit}))))("preserves $method $unit differences across DST checkpoints",async({method,unit})=>{
  const source=`const log=[],a=Temporal.ZonedDateTime.from('2021-03-13T12:00-05:00[America/New_York]');
    const value=a.${method}({year:2021,month:3,get day(){log.push(1);mark(1);return 14},hour:12,timeZone:'America/New_York'},
      {get largestUnit(){log.push(2);mark(2);return '${unit}'}});return [value.${unit==='day'?'days':'hours'},log]`;
  const expected={ok:true,returnValue:[(method==='until'?1:-1)*(unit==='day'?1:23),[1,2]]};let snapshot;
  for(const stop of [1,2]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error('Repeated DST hook');if(n===stop)entered.resolve();
    },'re-issue')}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error('Completed before DST hook')})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated DST hook')},'re-issue')}})).toMatchObject(expected);
});

it.each(['until','since'])("retains %s zone mismatch ordering at equal epochs",async method=>{
  const source=`const log=[],a=new Temporal.ZonedDateTime(0n,'UTC'),b=new Temporal.ZonedDateTime(0n,'+01:00');
    try{a.${method}(b,{get largestUnit(){log.push(1);mark();return 'day'},get roundingIncrement(){log.push(2);return 1},
      get roundingMode(){log.push(3);return 'trunc'},get smallestUnit(){log.push(4);return 'day'}})}catch(error){return [error.name,log]}`;
  const expected={ok:true,returnValue:['RangeError',[1,2,3,4]]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error('Completed before zone check')})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated zone-check option')},'re-issue')}})).toMatchObject(expected);
});
