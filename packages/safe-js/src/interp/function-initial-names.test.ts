import {expect,it,vi} from "vitest";
import {Budget,dump,run} from "../index.js";

it.each([
  ["RegExp.prototype[Symbol.split]","[Symbol.split]"],
  ["RegExp.prototype[Symbol.match]","[Symbol.match]"],
  ["Symbol.prototype[Symbol.toPrimitive]","[Symbol.toPrimitive]"],
  ["Function.prototype[Symbol.hasInstance]","[Symbol.hasInstance]"],
  ["Object.getOwnPropertyDescriptor(Array,Symbol.species).get","get [Symbol.species]"],
  ["Object.getOwnPropertyDescriptor(Map.prototype,'size').get","get size"],
  ["Object.getOwnPropertyDescriptor(Object.prototype,'__proto__').get","get __proto__"],
  ["Object.getOwnPropertyDescriptor(Object.prototype,'__proto__').set","set __proto__"]
])("retains the initial built-in name for %s",async(expression,name)=>{
  const text=`function ${name}() { [native code] }`;
  const source=`const fn=${expression};Object.defineProperty(fn,'name',{value:'changed'});
    return [fn.toString(),String(fn),Function.prototype.toString.call(fn)];`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:[text,text,text]});
});

it("keeps symbol names through output admission and repeated restores",async()=>{
  const source="prefix();const fn=RegExp.prototype[Symbol.split];Object.defineProperty(fn,'name',{value:'changed'});return fn.toString();";
  const prefix=vi.fn();const execution=run(source,{bindings:{prefix},budget:new Budget({stringLength:30})});
  await expect(execution).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{prefix}}))
    .toMatchObject({ok:true,returnValue:"function [Symbol.split]() { [native code] }"});
  expect(prefix).toHaveBeenCalledOnce();
});
