import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([
  {name:"object", input:"({a:1})", selected:"copy", prototype:"Object.prototype"},
  {name:"null prototype", input:"Object.create(null)", selected:"copy", prototype:"Object.prototype"},
  {name:"array", input:"[1]", selected:"copy", prototype:"Array.prototype"},
  {name:"map", input:"new Map([[1,{a:1}]])", selected:"copy", prototype:"Map.prototype"},
  {name:"map entry", input:"new Map([[1,{a:1}]])", selected:"copy.get(1)", prototype:"Object.prototype"},
  {name:"set", input:"new Set([1])", selected:"copy", prototype:"Set.prototype"},
  {name:"date", input:"new Date(0)", selected:"copy", prototype:"Date.prototype"},
  {name:"regexp", input:"/a/g", selected:"copy", prototype:"RegExp.prototype"},
  {name:"box", input:"new Number(1)", selected:"copy", prototype:"Number.prototype"},
  {name:"buffer", input:"new ArrayBuffer(4)", selected:"copy", prototype:"ArrayBuffer.prototype"},
  {name:"typed array", input:"new Uint8Array([1])", selected:"copy", prototype:"Uint8Array.prototype"},
  {name:"typed array buffer", input:"new Uint8Array([1])", selected:"copy.buffer", prototype:"ArrayBuffer.prototype"},
  {name:"shared buffer", input:"new SharedArrayBuffer(4)", selected:"copy", prototype:"SharedArrayBuffer.prototype"},
  {name:"data view", input:"new DataView(new ArrayBuffer(4))", selected:"copy", prototype:"DataView.prototype"},
  {name:"error", input:"new TypeError('bad')", selected:"copy", prototype:"TypeError.prototype"},
])("restores structured clone $name in the cloning realm", async ({input,selected,prototype}) => {
  const owner=await run("return eval");
  const source=`const input=${input};const copy=foreign("structuredClone")(input);const value=${selected};mark();return [copy!==input,Object.getPrototypeOf(value)===foreign(${JSON.stringify(prototype)}),Object.getPrototypeOf(value)===${prototype}];`;
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{foreign:owner.returnValue,mark:declareHostOperation(()=>reached(),"re-issue")}});
  await Promise.race([ready,original.then(()=>{throw new Error("Completed before checkpoint");})]);
  await original.pause();
  let snapshot;
  try{snapshot=JSON.parse(await dump(original));}finally{original.resume();}
  expect(await original).toMatchObject({ok:true,returnValue:[true,true,false]});
  expect(await run(source,{snapshot,bindings:{foreign:owner.returnValue,
    mark:declareHostOperation(()=>{throw new Error("Completed clone repeated");},"re-issue")
  }})).toMatchObject({ok:true,returnValue:[true,true,false]});
});

it("retains the cloning realm when called through the low-level builtin API", async () => {
  const {Budget} = await import("./interp/budget.js");
  const {createBuiltinBindings} = await import("./interp/globals.js");
  const {getSandboxPrototype} = await import("./interp/object-model.js");
  const {isSandboxClosure} = await import("./interp/values.js");
  const budget = new Budget();
  const bindings = createBuiltinBindings({budget});
  const other = new Budget();
  createBuiltinBindings({budget:other});
  const clone = bindings.structuredClone;
  if (!isSandboxClosure(clone)) throw new Error("Missing structuredClone");
  const copy = await clone.call([{nested:[1]}]) as {nested:number[]};
  expect(getSandboxPrototype(copy, other)).toBe(getSandboxPrototype({}, budget));
  expect(getSandboxPrototype(copy.nested, other)).toBe(getSandboxPrototype([], budget));
});


it.each([false,true])("preserves cloned graph aliases and realms across recovery (transfer=%s)", async transfer => {
  const owner=await run("return eval");
  const source=`
    const buffer=new ArrayBuffer(4);new Uint8Array(buffer)[1]=7;
    const input={buffer,view:new Uint8Array(buffer),data:new DataView(buffer)};
    input.self=input;input.map=new Map([[input,input.view]]);
    const copy=foreign("structuredClone")(input,${transfer ? "{transfer:[buffer]}" : "undefined"});
    mark();
    return [copy.self===copy,copy.map.get(copy)===copy.view,copy.view.buffer===copy.buffer,
      copy.data.buffer===copy.buffer,copy.view[1],buffer.detached,
      Object.getPrototypeOf(copy.buffer)===foreign("ArrayBuffer.prototype"),
      Object.getPrototypeOf(input)===Object.prototype];`;
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{foreign:owner.returnValue,mark:declareHostOperation(()=>reached(),"re-issue")}});
  await Promise.race([ready,original.then(()=>{throw new Error("Completed before checkpoint");})]);
  await original.pause();
  let snapshot;
  try{snapshot=JSON.parse(await dump(original));}finally{original.resume();}
  const expected=[true,true,true,true,7,transfer,true,true];
  expect(await original).toMatchObject({ok:true,returnValue:expected});
  expect(await run(source,{snapshot,bindings:{foreign:owner.returnValue,
    mark:declareHostOperation(()=>{throw new Error("Completed clone repeated");},"re-issue")
  }})).toMatchObject({ok:true,returnValue:expected});
});

it("keeps default prototypes for data cloned without installed realm intrinsics", async () => {
  const {Budget} = await import("./interp/budget.js");
  const {createBuiltinBindings} = await import("./interp/globals.js");
  const {createStructuredCloneGlobal} = await import("./interp/globals/structured-clone.js");
  const {getSandboxPrototype} = await import("./interp/object-model.js");
  const {deepCopyFromSandbox} = await import("./interp/values.js");
  const clone = createStructuredCloneGlobal(new Budget());
  const {createSandboxDate} = await import("./interp/date.js");
  const value = {array:[1],date:createSandboxDate(0),view:new Uint8Array([7])};
  const copy = await clone.call([value]) as typeof value;
  const budget = new Budget();
  createBuiltinBindings({budget});
  for (const [original,cloned] of [[value,copy],[value.array,copy.array],[value.date,copy.date],
    [value.view,copy.view],[value.view.buffer,copy.view.buffer]])
    expect(getSandboxPrototype(cloned,budget)).toBe(getSandboxPrototype(original,budget));
  expect(Object.getPrototypeOf(deepCopyFromSandbox(copy))).toBe(Object.prototype);
});
