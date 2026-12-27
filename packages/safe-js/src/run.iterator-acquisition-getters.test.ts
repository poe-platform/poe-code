import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";
import {restore} from "./restore.js";

const consumers = [
  "for(const value of source)return value",
  "for await(const value of source)return value",
  "return [...source][0]",
  "const [value]=source;return value",
  "function f([value]){return value}return f(source)",
  "function* f(){yield* source}return f().next().value",
  "async function* f(){yield* source}return (await f().next()).value"
];

it.each([
  ...consumers.flatMap(consumer => [
    {name: `method getter: ${consumer}`, source: `const source={get [Symbol.iterator](){delete this[Symbol.iterator];mark();return function(){return [7].values()}}};${consumer}`},
    {name: `next getter: ${consumer}`, source: `let factories=0,count=0;const source={[Symbol.iterator](){if(++factories>1)throw Error('Repeated factory');return {get next(){delete this.next;mark();return function(){return {done:count++>0,value:7}}}}}};${consumer}`}
  ]),
  {name: "async method getter", source: "const source={get [Symbol.asyncIterator](){delete this[Symbol.asyncIterator];mark();return function(){return {next(){return {done:false,value:7}}}}}};for await(const value of source)return value"},
  {name: "async next getter", source: "const source={[Symbol.asyncIterator](){delete this[Symbol.asyncIterator];return {get next(){delete this.next;mark();return function(){return {done:false,value:7}}}}}};for await(const value of source)return value"},
  {name: "async fallback getter", source: "let reads=0;const source={get [Symbol.asyncIterator](){if(++reads>1)throw Error('Repeated async lookup');return null},get [Symbol.iterator](){delete this[Symbol.iterator];mark();return function(){return [7].values()}}};for await(const value of source)return value"},
  {name: "async getter returning null", source: "const source={get [Symbol.asyncIterator](){delete this[Symbol.asyncIterator];mark();return null},[Symbol.iterator](){return [7].values()}};for await(const value of source)return value"},
  {name: "abrupt method getter", source: "const source={get [Symbol.iterator](){mark();throw 7}};try{return [...source]}catch(error){return error}"},
  {name: "abrupt next getter", source: "const source={[Symbol.iterator](){return {get next(){mark();throw 7}}}};try{return [...source]}catch(error){return error}"},
  {name: "primitive method getter", source: "Object.defineProperty(String.prototype,Symbol.iterator,{get(){mark();const value=this.length;return function(){return [value].values()}}});return [...'1234567'][0]"},
  {name: "bound getter", source: "const source={};Object.defineProperty(source,Symbol.iterator,{get:(function(){mark();return function(){return [7].values()}}).bind(null)});return [...source][0]"},
  {name: "proxied getter function", source: "const source={};Object.defineProperty(source,Symbol.iterator,{get:new Proxy(function(){return function(){return [7].values()}},{apply(target,receiver,args){mark();return Reflect.apply(target,receiver,args)}})});return [...source][0]"}
])("resumes iterator acquisition in $name", async ({source}) => {
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await Promise.race([entered.promise, original.then(() => {throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try {await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {original.resume(); expect(await original).toMatchObject({ok: true, returnValue: 7});}
  for (let cycle=0;cycle<2;cycle++) expect(await run(source, {snapshot, bindings: {
    mark: declareHostOperation(() => {throw new Error("Repeated completed getter work");}, "re-issue")
  }})).toMatchObject({ok: true, returnValue: 7});
});

it("checkpoints method lookup, factory and next lookup in sequence", async () => {
  const source = `const log=[];const source={get [Symbol.iterator](){log.push('method');mark(1);
    return function(){log.push('factory');mark(2);return {get next(){log.push('next');mark(3);
      return function(){return {done:false,value:7}}}}}}};
    const [value]=source;return [value,log];`;
  let snapshot;
  for (const step of [1,2,3]) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((value: number) => {
      if (value < step) throw new Error("Repeated completed acquisition work");
      if (value === step) entered.resolve();
    }, "re-issue")}});
    await Promise.race([entered.promise, execution.then(() => {throw new Error("Finished before checkpoint");})]);
    try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
    finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: [7,["method","factory","next"]]});}
    expect(() => restore(snapshot, {source})).not.toThrow();
    for (const corruption of ["receiver", "phase", "iterator"]) {
      const wire = structuredClone(snapshot);
      const state = Object.values(wire.heap as Record<string, {expressionStates?: Record<string, Record<string, unknown>>}>)
        .flatMap(node => Object.values(node.expressionStates ?? {})).find(expression => expression.kind === "iterator-acquire")!;
      if (corruption === "receiver") (state.call as Record<string, unknown>).thisValue = null;
      if (corruption === "phase") state.phase = "invalid";
      if (corruption === "iterator") state.iteratorObject = null;
      expect(() => restore(wire, {source})).toThrow();
    }
  }
  expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {
    throw new Error("Repeated completed acquisition work");
  }, "re-issue")}})).toMatchObject({ok: true, returnValue: [7,["method","factory","next"]]});
});
