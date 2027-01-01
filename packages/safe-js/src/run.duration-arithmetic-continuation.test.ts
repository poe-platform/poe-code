import {expect,it,vi} from "vitest";
import {Budget,dump,run} from "./index.js";
import {restore} from "./restore.js";

it.each(["add","subtract"])("retains Duration.%s through successive field reads and conversions",async method=>{
  const source=`effect();const input={get hours(){delete input.hours;mark(1);return {valueOf(){mark(2);return 1}}},get minutes(){delete input.minutes;mark(3);return 15}};
    const result=Temporal.Duration.from({hours:2}).${method}(input);return [result.hours,result.minutes,Object.getPrototypeOf(result)===Temporal.Duration.prototype];`;
  const expected={ok:true,returnValue:[method==="add"?3:0,method==="add"?15:45,true]},effect=vi.fn();let snapshot;
  for(const stop of [1,2,3]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{effect,mark:(index:number)=>{
      if(index<stop)throw new Error("Repeated duration input");if(index===stop)entered.resolve();
    }}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Finished before checkpoint")})]);
    try{
      await task.pause();snapshot=JSON.parse(await dump(task));
      const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
      const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation===`Temporal.Duration.${method}`);
      heap[frame.state.id].entries.phase="invalid";expect(()=>restore(invalid,{source})).toThrow();
    }finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  expect(await run(source,{snapshot,bindings:{effect,mark:()=>{throw new Error("Repeated input")}}})).toMatchObject(expected);
  expect(effect).toHaveBeenCalledOnce();
});

it.each(["add","subtract"].flatMap(method=>["string","fields","branded"].map(kind=>({method,kind}))))(
  "retains Duration.$method $kind input and result through tiny budgets",async({method,kind})=>{
  const source=`effect();const receiver=Temporal.Duration.from({hours:2}),input=${kind==="string"?"'PT1H15M'":kind==="branded"?"Temporal.Duration.from({hours:1,minutes:15})":"{hours:1,minutes:15}"};await 0;
    const result=receiver.${method}(input);return [result.hours,result.minutes,Object.getPrototypeOf(result)===Temporal.Duration.prototype];`;
  const expected={ok:true,returnValue:[method==="add"?3:0,method==="add"?15:45,true]},effect=vi.fn();
  const initial=run(source,{bindings:{effect}});let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:2})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);expect(effect).toHaveBeenCalledOnce();
});

it.each(["add","subtract"].flatMap(method=>["nested","abrupt"].map(kind=>({method,kind}))))(
  "retains Duration.$method $kind conversion",async({method,kind})=>{
  const source=`const reason={};try {return Temporal.Duration.from({hours:2}).${method}({hours:{valueOf(){
    ${kind==="nested"?"return new Temporal.Duration().add({get hours(){mark();return 1}}).hours":"mark();throw reason"}
  }}}).hours;}catch(error){return error===reason}`;
  const expected={ok:true,returnValue:kind==="abrupt"?true:method==="add"?3:1},entered=Promise.withResolvers<void>();
  const initial=run(source,{bindings:{mark:()=>entered.resolve()}});await entered.promise;
  try{
    await initial.pause();const snapshot=JSON.parse(await dump(initial));
    expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated conversion")}}})).toMatchObject(expected);
  }finally{initial.resume();expect(await initial).toMatchObject(expected);}
});
