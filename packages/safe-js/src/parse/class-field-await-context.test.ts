import {expect,it} from "vitest";
import {parseEvalScript,parseSourceModule} from "./parser.js";
import {dump,run} from "../index.js";

it.each([
  "async function f(){return class {x=await}}",
  "async function* f(){return class {#x=await;read(){return this.#x}}}",
  "async function f(){return class {x=()=>await}}",
  "class C{static x=class {x=await}}",
  "class C{static x=()=>await}",
  "class C{static x=function(){return await}}"
])("uses field-initializer identifier grammar in script code: %s",source=>{
  for(const prefix of ["",'"use strict";'])expect(()=>parseEvalScript(prefix+source)).not.toThrow();
  expect(()=>parseSourceModule(source)).toThrow();
});

it.each([
  "async function f(){return class {[await 1]=2}}",
  "async function f(){return class {static [await 1]=2}}",
  "class C{x=async()=>await 1}",
  "class C{static x=async()=>await 1}",
  "class C{static x=({await:1})}"
])("preserves async expressions in keys and nested functions: %s",source=>{
  expect(()=>parseEvalScript(source)).not.toThrow();
  expect(()=>parseSourceModule(source)).not.toThrow();
});

it.each([
  "class C{static x=await}",
  "class C{static #x=await}",
  "class C{static x=({await})}",
  "class C{static x=\\u0061wait}",
  "async function f(){return class {static x=await}}",
  "async function f(){return class {x=await 1}}",
  "async function f(){return class {[await]=1}}",
  "class C{static {await;}}"
])("rejects await outside its allowed field grammar: %s",source=>{
  expect(()=>parseEvalScript(source)).toThrow();
  expect(()=>parseSourceModule(source)).toThrow();
});

it("retains an instance field's await identifier across repeated class restoration",async()=>{
  const source=`const C=await (0,eval)('var await=7;async function getClass(){return class {value=await;read=()=>await}};getClass()');
    await 0;const value=new C();globalThis.await=9;return [value.value,value.read()];`;
  const expected={ok:true,returnValue:[7,9]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial));
  expect(await initial).toMatchObject(expected);
  for(let cycle=0;cycle<2;cycle++){
    const task=run(source,{snapshot});
    snapshot=JSON.parse(await dump(task));
    expect(await task).toMatchObject(expected);
  }
});
