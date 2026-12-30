import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it("retains PlainTime constructor conversions across successive checkpoints",async()=>{
  const source=`const log=[];const value=new Temporal.PlainTime({get valueOf(){log.push("get");mark(1);return function(){log.push("hour");mark(2);return 1}}},
    {valueOf(){log.push("minute");mark(3);return 2}});return [value.hour,value.minute,log]`;
  const expected={ok:true,returnValue:[1,2,["get","hour","minute"]]};let snapshot;
  for(const stop of [1,2,3]){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated PlainTime constructor conversion");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before requested conversion")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject(expected);
});

it("retains PlainTime constructor result during custom prototype lookup",async()=>{
  const source=`const prototype={};let calls=0;const target=new Proxy(function(){},{get(t,key){if(key==="prototype"){mark();return prototype}return Reflect.get(t,key)}});
    const value=Reflect.construct(Temporal.PlainTime,[{valueOf(){calls++;return 1}}],target);
    return [Object.getPrototypeOf(value)===prototype,calls,Temporal.PlainTime.prototype.toString.call(value)]`;
  const expected={ok:true,returnValue:[true,1,"01:00:00"]};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before prototype lookup")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated prototype lookup")},"re-issue")}}))
    .toMatchObject(expected);
});

it("advances PlainTime constructor argument hooks through small step slices",async()=>{
  const source=`let calls=0;await 0;const value=new Temporal.PlainTime({valueOf(){calls++;return 1}},{toString(){calls++;return "2"}});
    return [value.hour,value.minute,calls,Object.getPrototypeOf(value)===Temporal.PlainTime.prototype]`;
  const expected={ok:true,returnValue:[1,2,2,true]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});


it.each(["negative fraction","out of range","infinite","abrupt","nested"])("preserves PlainTime constructor %s across recovery",async kind=>{
  const source=`const failure={},log=[];let result;
    try{const value=new Temporal.PlainTime(${kind==="negative fraction"?'-0.5':kind==="out of range"?'24':'1'},{valueOf(){log.push("minute");
      ${kind==="nested"?'return new Temporal.PlainTime({valueOf(){mark();return 2.75}}).hour':
        'mark();'+(kind==="abrupt"?'throw failure':`return ${kind==="infinite"?'Infinity':'2.75'}`)}
    }},{valueOf(){log.push("second");return 1.5}});result=[value.hour,Object.is(value.hour,-0),value.minute,value.second]}
    catch(error){result=error===failure?true:error.name}return [result,log]`;
  const expected={ok:true,returnValue:[kind==="abrupt"?true:["infinite","out of range"].includes(kind)?"RangeError":
    [kind==="negative fraction"?0:1,false,2,1],["minute",...(["infinite","abrupt"].includes(kind)?[]:["second"])]]};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before conversion")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated constructor hook")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["subclass","bound"])("restores a %s PlainTime constructor",async kind=>{
  const source=`${kind==="subclass"?'class C extends Temporal.PlainTime{}':'const C=Temporal.PlainTime.bind(null,1)'};
    const value=new C({valueOf(){mark();return 2.75}});return [value.hour,value.minute,value instanceof C,value instanceof Temporal.PlainTime]`;
  const expected={ok:true,returnValue:[kind==="subclass"?2:1,kind==="subclass"?0:2,true,true]};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before constructor hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated constructor hook")},"re-issue")}}))
    .toMatchObject(expected);
});
