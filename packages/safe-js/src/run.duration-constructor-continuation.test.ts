import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it("retains Duration constructor conversions across successive checkpoints",async()=>{
  const source=`const log=[];const value=new Temporal.Duration({get valueOf(){log.push("get");mark(1);return function(){log.push("years");mark(2);return 1}}},
    {valueOf(){log.push("months");mark(3);return 2}});return [value.years,value.months,log]`;
  const expected={ok:true,returnValue:[1,2,["get","years","months"]]};let snapshot;
  for(const stop of [1,2,3]){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated Duration constructor conversion");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before requested conversion")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject(expected);
});

it("retains Duration constructor result during custom prototype lookup",async()=>{
  const source=`const prototype={};let calls=0;const target=new Proxy(function(){},{get(t,key){if(key==="prototype"){mark();return prototype}return Reflect.get(t,key)}});
    const value=Reflect.construct(Temporal.Duration,[{valueOf(){calls++;return 1}}],target);
    return [Object.getPrototypeOf(value)===prototype,calls,Temporal.Duration.prototype.toString.call(value)]`;
  const expected={ok:true,returnValue:[true,1,"P1Y"]};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before prototype lookup")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated prototype lookup")},"re-issue")}}))
    .toMatchObject(expected);
});

it("advances Duration constructor argument hooks through small step slices",async()=>{
  const source=`let calls=0;await 0;const value=new Temporal.Duration({valueOf(){calls++;return 1}},{toString(){calls++;return "2"}});
    return [value.years,value.months,calls,Object.getPrototypeOf(value)===Temporal.Duration.prototype]`;
  const expected={ok:true,returnValue:[1,2,2,true]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["negative zero","mixed signs","fraction","abrupt","nested"])("preserves Duration constructor %s across recovery",async kind=>{
  const source=`const failure={},log=[];let result;
    try{const value=new Temporal.Duration(${kind==="negative zero"?'-0':'1'},{valueOf(){log.push("months");
      ${kind==="nested"?'return new Temporal.Duration({valueOf(){mark();return 2}}).years':
        'mark();'+(kind==="abrupt"?'throw failure':`return ${kind==="fraction"?'1.5':kind==="mixed signs"?'-1':'2'}`)}
    }},{valueOf(){log.push("weeks");return 1}});result=[value.years,Object.is(value.years,-0),value.months,value.weeks]}
    catch(error){result=error===failure?true:error.name}return [result,log]`;
  const expected={ok:true,returnValue:[kind==="abrupt"?true:["fraction","mixed signs"].includes(kind)?"RangeError":
    [kind==="negative zero"?0:1,false,2,1],["months",...(["fraction","abrupt"].includes(kind)?[]:["weeks"])]]};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before conversion")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated constructor hook")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["subclass","bound"])("restores a %s Duration constructor",async kind=>{
  const source=`${kind==="subclass"?'class C extends Temporal.Duration{}':'const C=Temporal.Duration.bind(null,1)'};
    const value=new C({valueOf(){mark();return 2}});return [value.years,value.months,value instanceof C,value instanceof Temporal.Duration]`;
  const expected={ok:true,returnValue:[kind==="subclass"?2:1,kind==="subclass"?0:2,true,true]};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before constructor hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated constructor hook")},"re-issue")}}))
    .toMatchObject(expected);
});
