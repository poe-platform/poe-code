import {expect, it} from "vitest";
import {createRealm} from "../realm.js";
import {run} from "../run.js";
import {declareHostOperation} from "./host-bridge.js";
import {Budget} from "./budget.js";
import {Scope} from "./scope.js";
import {createBuiltinBindings} from "./globals.js";
import {getArrayValuesIntrinsic} from "./object-model.js";
import {createSandboxArguments, cloneSandboxValue, deepCopyFromSandbox, isSandboxClosure, measureSandboxData} from "./values.js";
import {internalSymbols} from "./internal-symbols.js";
import {serializeArguments} from "../snapshot/arguments.js";
import {dump} from "../dump.js";

const functions = [
  {kind: "mapped", parameters: "a", directive: ""},
  {kind: "strict", parameters: "a", directive: "'use strict';"},
  {kind: "non-simple", parameters: "a=0", directive: ""}
];

it.each(functions)("gives $kind arguments the array values intrinsic", async ({parameters, directive}) => {
  const realm = createRealm({classicScripts: true});
  try {
    expect(await realm.evaluate(`function values(${parameters}) {${directive}
      const descriptor=Object.getOwnPropertyDescriptor(arguments,Symbol.iterator);
      return [arguments[Symbol.iterator]===Array.prototype.values,descriptor.value===Array.prototype.values,
        descriptor.writable,descriptor.enumerable,descriptor.configurable];
    } values(1);`)).toMatchObject({ok: true, returnValue: [true,true,true,false,true]});
  } finally {await realm.close();}
});

it.each(functions)("keeps a $kind arguments iterator exhausted after length grows", async ({parameters, directive}) => {
  const realm = createRealm({classicScripts: true});
  try {
    expect(await realm.evaluate(`function values(${parameters}) {${directive}
      const iterator=arguments[Symbol.iterator]();
      const first=iterator.next(); const done=iterator.next();
      arguments[1]=2; arguments.length=2;
      return [first,done,iterator.next(),Object.getPrototypeOf(iterator)===Object.getPrototypeOf([][Symbol.iterator]())];
    } values(1);`)).toMatchObject({ok: true, returnValue: [
      {value: 1, done: false}, {value: undefined, done: true}, {value: undefined, done: true}, true
    ]});
  } finally {await realm.close();}
});

it("uses the original array values intrinsic even when its public property changes", async () => {
  const realm = createRealm({classicScripts: true});
  try {
    expect(await realm.evaluate(`const original=Array.prototype.values;
      Array.prototype.values=()=>99;
      function values(){return arguments[Symbol.iterator]===original}
      values();`)).toMatchObject({ok: true, returnValue: true});
  } finally {await realm.close();}
});

it.each(functions)("preserves $kind arguments iterator identity across repeated checkpoints", async ({parameters, directive}) => {
  let realm = createRealm({classicScripts: true});
  try {
    expect(await realm.evaluate(`function values(${parameters}) {${directive} return arguments}
      const saved=values(1,2); void 0;`)).toMatchObject({ok: true});
    for (let cycle=0;cycle<2;cycle++) {
      const snapshot=JSON.parse(await dump(realm));
      await realm.close();
      realm=createRealm({snapshot});
      expect(await realm.evaluate(`[
        saved[Symbol.iterator]===Array.prototype.values,
        Array.from(saved),saved[Symbol.iterator]().next()
      ];`)).toMatchObject({ok: true, returnValue: [true,[1,2],{value:1,done:false}]});
    }
  } finally {await realm.close();}
});


it("retains the defining intrinsic in SDK functions after their run closes", async () => {
  const result = await run(`const original=Array.prototype.values;
    Array.prototype.values=()=>99;
    return [function(){return arguments[Symbol.iterator]},original];`);
  if (!Array.isArray(result.returnValue) || !isSandboxClosure(result.returnValue[0])) throw new Error("Missing factory");
  await run("Array.prototype.values=()=>0");
  expect(await result.returnValue[0].call([], {stack: [], thisValue: undefined})).toBe(result.returnValue[1]);
});

it("copies guest argument iterators as intrinsics and exports synchronous host iteration", async () => {
  const result = await run("function values(){return Object.freeze(arguments)} return [values(1,2),Array.prototype.values];");
  if (!Array.isArray(result.returnValue)) throw new Error("Missing arguments");
  const [args, intrinsic] = result.returnValue;
  const cloned = cloneSandboxValue(args);
  expect(Object.getOwnPropertyDescriptor(cloned, Symbol.iterator)?.value).toBe(intrinsic);
  const host = deepCopyFromSandbox(cloned) as Iterable<number>;
  expect(Object.getOwnPropertyDescriptor(host, Symbol.iterator)?.value).toBe(Array.prototype.values);
  expect([...host]).toEqual([1,2]);
  expect(Object.isFrozen(host)).toBe(true);
});

it("restores the guest intrinsic when host argument copies return to their realm", async () => {
  expect(await run(`function values(){return echo(arguments)}
    const args=values(1,2);
    return [args[Symbol.iterator]===Array.prototype.values,args[Symbol.iterator]().next()];`, {
    bindings: {echo: (args: Iterable<number>) => {expect([...args]).toEqual([1,2]);return args;}}
  })).toMatchObject({ok:true,returnValue:[true,{value:1,done:false}]});
});

it("accounts for mutable iterator properties before lazy arguments materialize", () => {
  const budget=new Budget();
  createBuiltinBindings({budget});
  const iterator=getArrayValuesIntrinsic(budget);
  if (!isSandboxClosure(iterator)) throw new Error("Missing intrinsic");
  iterator.properties!.payload="x".repeat(100);
  const scope=new Scope();
  scope.declareDeferredArguments("arguments","let",[1],iterator);
  const roots=scope.retainedDataRoots();
  const before=measureSandboxData(roots);
  expect(before).toBeGreaterThan(100);
  scope.lookup("arguments");
  expect(measureSandboxData(roots)).toBe(before);
});


it.each(["direct", "for-of", "for-await"])("continues %s arguments iteration after a public checkpoint", async mode => {
  const body=mode==="direct"
    ? `const it=arguments[Symbol.iterator]();const first=it.next().value;await wait();return [first,it.next().value,it.next().done];`
    : `const result=[];for ${mode==="for-await" ? "await " : ""}(const value of arguments){result.push(value);if(result.length===1)await wait()}return result;`;
  const source=`async function values(){${body}}return await values(1,2);`;
  let finish!:()=>void;
  let waiting!:()=>void;
  const reached=new Promise<void>(resolve=>{waiting=resolve});
  const original=run(source,{bindings:{wait:declareHostOperation(()=>new Promise<void>(resolve=>{finish=resolve;waiting()}),"re-issue")}});
  await reached;
  const checkpoint=JSON.parse(await dump(original));
  finish();
  const expected=mode==="direct"?[1,2,true]:[1,2];
  expect(await original).toMatchObject({ok:true,returnValue:expected});
  expect(await run(source,{snapshot:checkpoint,bindings:{wait:declareHostOperation(()=>Promise.resolve(),"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});


it("keeps distinct host capability paths on imported arguments properties", async () => {
  const input=Object.assign(createSandboxArguments([]),{first:()=>1,second:()=>2});
  expect(await run("return [input.first(),input.second()];",{bindings:{input}}))
    .toMatchObject({ok:true,returnValue:[1,2]});
});


it.each(["binding","entrypoint"])("imports arguments into the destination realm through %s", async mode => {
  const original=await run("function f(){return arguments}return f(1,2)");
  const body=`const it=args[Symbol.iterator]();return [args[Symbol.iterator]===Array.prototype.values,
    Object.getPrototypeOf(it)===Object.getPrototypeOf([][Symbol.iterator]()),it.next()];`;
  const result=mode==="binding"
    ? await run(body,{bindings:{args:original.returnValue!}})
    : await run(`export default function(args){${body}}`,{entryPointArgs:[original.returnValue!]});
  expect(result).toMatchObject({ok:true,returnValue:[true,true,{value:1,done:false}]});
});

it.each(["mapped-arguments","guest-arguments","arguments"])("restores the intrinsic from legacy %s markers", async kind => {
  let realm=createRealm({classicScripts:true});
  try {
    expect(await realm.evaluate(`const saved=(function(){${kind==="mapped-arguments"?"":"'use strict';"}return arguments})(1,2);void 0`))
      .toMatchObject({ok:true});
    const snapshot=JSON.parse(await dump(realm));
    const entry=Object.entries(snapshot.heap).find(([,node])=>(node as {kind:string}).kind===(kind==="arguments"?"guest-arguments":kind));
    if (entry===undefined) throw new Error("Missing saved arguments");
    if (kind==="arguments") snapshot.heap[entry[0]]=serializeArguments(createSandboxArguments([1,2]),value=>value);
    else {
      const node=snapshot.heap[entry[0]];
      node.nativeIterator=true;
      const property=node.state.properties.properties.find(([key]:[{id?:number}])=>
        snapshot.heap[key?.id!]?.wellKnown==="iterator");
      if (property===undefined) throw new Error("Missing iterator descriptor");
      property[1].value={kind:"undefined"};
    }
    await realm.close();realm=createRealm({snapshot});
    expect(await realm.evaluate("[saved[Symbol.iterator]===Array.prototype.values,saved[Symbol.iterator]().next()];"))
      .toMatchObject({ok:true,returnValue:[true,{value:1,done:false}]});
  } finally {await realm.close();}
});

it("keeps deferred intrinsic charges consistent with the current internal symbol registry", () => {
  const budget=new Budget();createBuiltinBindings({budget});
  const iterator=getArrayValuesIntrinsic(budget);
  const scope=new Scope();scope.declareDeferredArguments("arguments","let",[1],iterator);
  const roots=scope.retainedDataRoots();
  const args=createSandboxArguments([1],undefined,iterator);
  try {
    internalSymbols.add(Symbol.iterator);
    expect(measureSandboxData(roots)).toBe(measureSandboxData([args]));
  } finally {internalSymbols.delete(Symbol.iterator);}
  expect(measureSandboxData(roots)).toBe(measureSandboxData([args]));
});
