import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";
import {restore} from "./restore.js";

it.each([
  {name: "for-of factory", source: "const source={[Symbol.iterator](){mark();return [7].values()}};for(const value of source)return value"},
  {name: "spread factory", source: "const source={[Symbol.iterator](){mark();return [7].values()}};return [...source][0]"},
  {name: "destructuring factory", source: "const source={[Symbol.iterator](){mark();return [7].values()}};const [value]=source;return value"},
  {name: "parameter factory", source: "const source={[Symbol.iterator](){mark();return [7].values()}};function f([value]){return value}return f(source)"},
  {name: "async factory", source: "const source={[Symbol.asyncIterator](){mark();return {next(){return {done:false,value:7}}}}};for await(const value of source)return value"},
  {name: "async fallback Promise subclass", source: "class Child extends Promise{}const source={[Symbol.iterator](){mark();return [{then(resolve){resolve(Child.resolve(7))}}].values()}};for await(const value of source)return value"},
  {name: "sync yield delegate factory", source: "const source={[Symbol.iterator](){mark();return [7].values()}};function* f(){yield*source}return f().next().value"},
  {name: "async yield delegate factory", source: "const source={[Symbol.asyncIterator](){mark();return {next(){return {done:false,value:7}}}}};async function* f(){yield*source}return (await f().next()).value"},
  {name: "tail factory", source: "function finish(){mark();return [7].values()}const source={[Symbol.iterator](){return finish()}};return [...source][0]"},
  {name: "self-deleting factory", source: "const source={[Symbol.iterator](){delete this[Symbol.iterator];mark();return [7].values()}};return [...source][0]"},
  {name: "primitive receiver factory", source: "String.prototype[Symbol.iterator]=function(){mark();return [this.length].values()};return [...'1234567'][0]"},
  {name: "invalid result", source: "const source={[Symbol.iterator](){mark();return 1}};try{return [...source]}catch(error){return error.name}", expected: "TypeError"},
  {name: "bound factory", source: "const source={[Symbol.iterator]:(function(){mark();return [this.value].values()}).bind({value:7})};return [...source][0]"},
  {name: "proxy factory", source: "const source={[Symbol.iterator]:new Proxy(function(){return [7].values()},{apply(target,receiver,args){mark();return Reflect.apply(target,receiver,args)}})};return [...source][0]"},
  {name: "await using head", source: "const source={[Symbol.iterator](){mark();return [{value:7,[Symbol.asyncDispose](){}}].values()}};for(await using value of source)return value.value"},
  {name: "later loop acquisitions", source: "let calls=0;const values=[];for(let i=0;i<3;i++){const source={[Symbol.iterator](){calls++;if(i===0)mark();return [i].values()}};values.push([...source][0])}return [values,calls]", expected: [[0,1,2],3]},
  {name: "completed async fallback", source: "let rhs=0,asyncRead=0,methodRead=0,factory=0;const source={get [Symbol.asyncIterator](){asyncRead++;return null},get [Symbol.iterator](){methodRead++;return function(){factory++;mark();return [7].values()}}};for await(const value of (rhs++,source))return [value,rhs,asyncRead,methodRead,factory]", expected: [7,1,1,1,1]}
])("resumes iterator acquisition inside $name", async ({source, expected = 7}) => {
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await Promise.race([entered.promise, original.then(() => {throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try {
    await original.pause();
    snapshot = JSON.parse(await dump(original));
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: expected});
  }
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, bindings: {
      mark: declareHostOperation(() => {throw new Error("Repeated completed protocol work");}, "re-issue")
    }})).toMatchObject({ok: true, returnValue: expected});
  }
});


it("checkpoints successive positions inside the same iterator factory", async () => {
  const source = "let calls=0;const source={[Symbol.iterator](){calls++;mark(1);mark(2);return [calls].values()}};return [...source][0]";
  let snapshot;
  for (const step of [1, 2]) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((value: number) => {
      if (value < step) throw new Error("Repeated completed factory work");
      if (value === step) entered.resolve();
    }, "re-issue")}});
    await Promise.race([entered.promise, execution.then(() => {throw new Error("Finished before checkpoint");})]);
    try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
    finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: 1});}
  }
  expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {
    throw new Error("Repeated completed factory work");
  }, "re-issue")}})).toMatchObject({ok: true, returnValue: 1});
});

it("rejects inconsistent iterator factory continuations", async () => {
  const source = "const source={[Symbol.iterator](){mark();return [7].values()}};return [...source][0]";
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await Promise.race([entered.promise, execution.then(() => {throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: 7});}
  expect(() => restore(snapshot, {source})).not.toThrow();
  for (const corruption of ["factory", "receiver", "async", "fallback", "frame", "kind"]) {
    const wire = structuredClone(snapshot);
    const state = Object.values(wire.heap as Record<string, {expressionStates?: Record<string, Record<string, unknown>>}>)
      .flatMap(node => Object.values(node.expressionStates ?? {})).find(expression => expression.kind === "iterator-acquire")!;
    const call = state.call as Record<string, unknown>;
    if (corruption === "factory") state.factory = {kind: "undefined"};
    if (corruption === "receiver") call.thisValue = null;
    if (corruption === "async") state.async = true;
    if (corruption === "fallback") state.fromSync = true;
    if (corruption === "frame") delete call.frame;
    if (corruption === "kind") state.kind = "spread";
    expect(() => restore(wire, {source}), corruption).toThrow();
  }
});
