import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each(["mark","mark, x","mark, ...rest","mark, x=1"])("retains legacy arguments assignment through checkpoints: %s",async parameters=>{
  const body=`const original=arguments;const before=typeof arguments;mark(1);
    {function arguments(){return 7}}mark(2);
    return [before,typeof arguments,arguments(),original[0]===mark]`;
  const source=`return Function(${JSON.stringify(parameters)},${JSON.stringify(body)})(mark)`;
  const expected=["object","function",7,true];
  let snapshot;
  for(const step of [1,2]){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<step)throw new Error("Repeated completed statement");
      if(value===step)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Finished before checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated mark");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each(["arguments","arguments=1","{arguments}"])("preserves explicit arguments parameter: %s",async parameter=>{
  const source=`return Function(${JSON.stringify(parameter)},"{function arguments(){return 7}}return arguments")(${parameter.startsWith('{')?'{arguments:3}':'3'})`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:3});
});

it.each([false,true])("retains outer arguments until an arrow's block function is evaluated: %s",async execute=>{
  const body=`return (()=>{const before=typeof arguments;if(${execute}){function arguments(){return 7}}
    return [before,typeof arguments,${execute?'arguments()':'arguments[0]'}]})()`;
  expect(await run(`return Function(${JSON.stringify(body)})(3)`))
    .toMatchObject({ok:true,returnValue:["object",execute?"function":"object",execute?7:3]});
});
