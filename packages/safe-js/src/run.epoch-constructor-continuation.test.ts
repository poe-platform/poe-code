import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it.each(["Instant","ZonedDateTime"])("retains %s epoch conversion across successive checkpoints",async kind=>{
  const source=`let calls=0;const value=new Temporal.${kind}({get [Symbol.toPrimitive](){calls++;mark(1);return function(hint){
    calls++;mark(2);if(hint!=="number")throw new Error("Wrong primitive hint");return "1234567890"}}}${kind==="ZonedDateTime"?',"UTC"':''});
    return [value.epochNanoseconds,calls]`;
  const expected={ok:true,returnValue:[1234567890n,2]};let snapshot;
  for(const stop of [1,2]){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated epoch conversion");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before requested conversion")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["Instant","ZonedDateTime"])("retains %s result during custom prototype lookup",async kind=>{
  const source=`const prototype={};let calls=0;const target=new Proxy(function(){},{get(t,key){if(key==="prototype"){mark();return prototype}return Reflect.get(t,key)}});
    const value=Reflect.construct(Temporal.${kind},[{valueOf(){calls++;return 12n}}${kind==="ZonedDateTime"?',"UTC"':''}],target);
    return [Object.getPrototypeOf(value)===prototype,calls,Object.getOwnPropertyDescriptor(Temporal.${kind}.prototype,"epochNanoseconds").get.call(value)]`;
  const expected={ok:true,returnValue:[true,1,12n]};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before prototype lookup")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated prototype lookup")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["Instant","ZonedDateTime"].flatMap(kind=>["string","boolean"].map(input=>({kind,input}))))(
  "advances $kind $input epoch conversion through budget slices",async({kind,input})=>{
  const source=`let calls=0;await 0;const value=new Temporal.${kind}({valueOf(){calls++;return ${input==="string"?'"1234567890"':'true'}}}${kind==="ZonedDateTime"?',"UTC"':''});
    return [value.epochNanoseconds,calls,Object.getPrototypeOf(value)===Temporal.${kind}.prototype]`;
  const expected={ok:true,returnValue:[input==="string"?1234567890n:1n,1,true]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:input==="string"?2:32})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["Instant","ZonedDateTime"].flatMap(kind=>[
  ["number","0","TypeError"],["symbol","Symbol()","TypeError"],["invalid string",'"no epoch"',"SyntaxError"],
  ["outside range","8640000000000000000001n","RangeError"],["minimum","-8640000000000000000000n",-8640000000000000000000n],
  ["maximum","8640000000000000000000n",8640000000000000000000n],["abrupt","undefined","reason"],
  ["subclass","12n",12n],["bound","12n",12n]
].map(([variant,input,expected])=>({kind,variant,input,expected}))))(
  "preserves $kind $variant behavior after epoch recovery",async({kind,variant,input,expected})=>{
  const source=`const reason={};let calls=0;const input={valueOf(){calls++;mark();${variant==="abrupt"?'throw reason':`return ${input}`}}};
    ${variant==="subclass"?`class C extends Temporal.${kind}{}`:variant==="bound"?`const C=Temporal.${kind}.bind(null)`:`const C=Temporal.${kind}`};
    let outcome;try{const value=new C(input${kind==="ZonedDateTime"?',"UTC"':''});outcome=value.epochNanoseconds;
    if(Object.getPrototypeOf(value)!==${variant==="bound"?`Temporal.${kind}`:'C'}.prototype)throw new Error("Wrong prototype");}
    catch(error){outcome=error===reason?"reason":error.name}return [outcome,calls]`;
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before conversion")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:[expected,1]});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[expected,1]});
});

it.each([
  ['8640000000000000000001n','{}','{}',"RangeError"],
  ['0n','{toString(){throw reason}}','{}',"TypeError"],
  ['0n','"no-zone"','{}',"RangeError"],
  ['0n','"UTC"','{toString(){throw reason}}',"TypeError"],
  ['0n','"UTC"','"no-calendar"',"RangeError"]
])("preserves ZonedDateTime validation order for %s %s %s",async(epoch,zone,calendar,expected)=>{
  const source=`const reason={};let outcome;try{new Temporal.ZonedDateTime({valueOf(){mark();return ${epoch}}},${zone},${calendar})}
    catch(error){outcome=error===reason?"unexpected coercion":error.name}return outcome`;
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before conversion")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});
