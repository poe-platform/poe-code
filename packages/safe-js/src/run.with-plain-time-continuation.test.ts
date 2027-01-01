import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

const receivers=[
  {kind:"PlainDateTime",expression:'new Temporal.PlainDateTime(2026,1,1,0,0,0,0,0,0,"gregory")'},
  {kind:"ZonedDateTime",expression:'new Temporal.ZonedDateTime(1767225600000000000n,"UTC","gregory")'}
];

it.each(receivers)("retains $kind time getters and coercions across successive checkpoints",async({kind,expression})=>{
  const source=`let calls=0;const result=${expression}.withPlainTime({
    get hour(){calls++;mark(1);return {valueOf(){calls++;mark(2);return 12}}},
    get minute(){calls++;mark(3);return {valueOf(){calls++;mark(4);return 34}}},
    get second(){calls++;mark(5);return {valueOf(){calls++;mark(6);return 56}}}});
    return [result.hour,result.minute,result.second,result.calendarId,Object.getPrototypeOf(result)===Temporal.${kind}.prototype,calls]`;
  const expected={ok:true,returnValue:[12,34,56,"gregory",true,6]};let snapshot;
  for(const stop of [1,2,3,4,5,6]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated time hook");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before time hook")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated time hook")},"re-issue")}})).toMatchObject(expected);
});

it.each(receivers.flatMap(receiver=>["object","string","branded","undefined"].map(input=>({...receiver,input}))))(
  "advances $kind $input time through one-step slices",async({kind,expression,input})=>{
  const argument=input==="object"?'{get hour(){calls++;return {valueOf(){calls++;return 12}}}}':input==="string"?'"12:00"':input==="branded"?'new Temporal.PlainTime(12)':'undefined';
  const source=`const receiver=${expression};let calls=0;const input=${argument};await 0;
    const result=receiver.withPlainTime(input);return [result.hour,result.calendarId,Object.getPrototypeOf(result)===Temporal.${kind}.prototype,calls]`;
  const expected={ok:true,returnValue:[input==="undefined"?0:12,"gregory",true,input==="object"?2:0]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(receivers.flatMap(receiver=>["abrupt","infinite","bigint","constrain"].map(variant=>({...receiver,variant}))))(
  "preserves $kind $variant time completion",async({expression,variant})=>{
  const source=`const reason={};let calls=0,result;try{result=${expression}.withPlainTime({get hour(){calls++;mark();
    ${variant==="abrupt"?'throw reason':`return ${variant==="infinite"?'Infinity':variant==="bigint"?'1n':'99'}`}}}).hour}
    catch(error){result=error===reason?"same":error.name}return [result,calls]`;
  const expected={ok:true,returnValue:[variant==="abrupt"?"same":variant==="infinite"?"RangeError":variant==="bigint"?"TypeError":23,1]};
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before time getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated time getter")},"re-issue")}})).toMatchObject(expected);
});

it.each(receivers)("retains nested $kind time replacement",async({expression})=>{
  const source=`let calls=0;const receiver=${expression};const result=receiver.withPlainTime({get hour(){calls++;
    const nested=receiver.withPlainTime({get hour(){calls++;mark();return 12}});return nested.hour}});return [result.hour,calls]`;
  const expected={ok:true,returnValue:[12,2]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before nested getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested getter")},"re-issue")}})).toMatchObject(expected);
});

it.each([
  ["2021-03-14T00:00-05:00[America/New_York]",2,"2021-03-14T03:30:00-04:00[America/New_York]"],
  ["2021-11-07T01:00-05:00[America/New_York]",1,"2021-11-07T01:30:00-04:00[America/New_York]"]
])("resolves changed local time with compatible disambiguation for %s",async(input,hour,expected)=>{
  const source=`let calls=0;const value=Temporal.ZonedDateTime.from(${JSON.stringify(input)});
    const result=Reflect.apply(value.withPlainTime,value,[{get hour(){calls++;mark();return ${hour}},minute:30}]);return [result.toString(),calls]`;
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before time getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:[expected,1]});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated time getter")},"re-issue")}})).toMatchObject({ok:true,returnValue:[expected,1]});
});

it("retains start of day when local midnight does not exist",async()=>{
  const source=`const receiver=Temporal.ZonedDateTime.from("2018-11-04T12:00-02:00[America/Sao_Paulo]");
    await 0;return receiver.withPlainTime().toString()`;
  const expected={ok:true,returnValue:"2018-11-04T01:00:00-02:00[America/Sao_Paulo]"};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(receivers)("validates saved $kind time progress",async({kind,expression})=>{
  const source=`return ${expression}.withPlainTime({hour:{valueOf(){mark();return 12}}}).hour`;
  const entered=Promise.withResolvers<void>(),bindings={mark:declareHostOperation(()=>entered.resolve(),"re-issue")};
  const task=run(source,{bindings});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before conversion")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:12});}
  for(const change of ["phase","missing input","index","missing field","missing conversion","result"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame" && node.operation===`Temporal.${kind}.withPlainTime`)!;
    const state=heap[frame.state.id].entries,input=heap[state.input.id].entries;
    if(change==="phase")state.phase="skip-input";
    if(change==="missing input")delete state.input;
    if(change==="index")input.index=7;
    if(change==="missing field")delete input.field;
    if(change==="missing conversion")delete heap[input.field.id].entries.conversion;
    if(change==="result")state.result="already-replaced";
    await expect(run(source,{snapshot:invalid,bindings}),change).rejects.toThrow();
  }
});

it.each(receivers)("retains $kind string input through repeated admission failures",async({expression})=>{
  const source=`let calls=0;const receiver=${expression},input="12:34:56.123456789";calls++;await 0;
    const result=receiver.withPlainTime(input);return [result.hour,result.minute,result.second,calls]`;
  const expected={ok:true,returnValue:[12,34,56,1]},initial=run(source);
  let snapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
  for(let cycle=0;cycle<2;cycle++){
    const task=run(source,{snapshot,budget:new Budget({stringLength:16})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(await run(source,{snapshot})).toMatchObject(expected);
});
