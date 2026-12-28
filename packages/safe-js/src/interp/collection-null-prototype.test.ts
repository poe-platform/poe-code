import {expect,it} from "vitest";
import {interpret} from "./interpreter.js";
import {parse} from "../parse.js";
import {createSandboxMap,createSandboxSet} from "./values.js";
import {Budget,dump,run,type RunSnapshot} from "../index.js";

it.each([['Map','get'],['Set','has']] as const)("respects explicitly removed %s prototypes",async(name,method)=>{
  const source=`const value=Object.setPrototypeOf(new ${name}(),null);const child=Object.create(value);return [typeof value.${method},typeof value.size,typeof child.${method},typeof child.size];`;
  const expected={ok:true,returnValue:['undefined','undefined','undefined','undefined']};
  expect(await run(source)).toMatchObject(expected);
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:"steps"})}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each([
  ["Map","get",()=>createSandboxMap([[1,2]])],
  ["Set","has",()=>createSandboxSet([1])]
] as const)("preserves bare SDK %s fallback",async(_name,method,create)=>{
  expect(await interpret(parse(`return [typeof value.${method},value.size]`),{bindings:{value:create()}}))
    .toMatchObject({ok:true,returnValue:['function',1]});
});

it.each([
  ["Map","get","[[1,2]]"],
  ["Set","has","[1]"]
] as const)("resolves null-prototype %s calls in host callbacks",async(name,method,items)=>{
  const bindings={hostInvoke:(fn:()=>unknown)=>fn()};
  for(const [setup,call,expected] of [
    ["",`value.${method}(1)`,"TypeError"],
    [`value.${method}=()=>99`, `value.${method}(1)`,99],
    ['value.custom=()=>123','value.custom()',123]
  ] as const){
    const source=`const value=Object.setPrototypeOf(new ${name}(${items}),null);${setup};return await hostInvoke(()=>{try{const result=${call};return result}catch(e){return e.name}});`;
    expect(await run(source,{bindings})).toMatchObject({ok:true,returnValue:expected});
  }
});
