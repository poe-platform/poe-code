import {expect, it, vi} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([false, true])("retains object rest at proxy key admission (extension=%s)", async extension => {
  const source = `let traps=0,lengths=0,conversions=0,reads=0;
    const keys={get length(){lengths++;return {valueOf(){conversions++;converted();return 4;}};},
      get 0(){reads++;return 'a';},get 1(){reads++;return 'b';},get 2(){reads++;return 'c';},get 3(){reads++;return 'd';}};
    const proxy=new Proxy({a:1,b:2,c:3,d:4},{ownKeys(){traps++;entered();return keys;}});
    const {a,...result}=proxy;return {a,keys:Object.keys(result).join(','),traps,lengths,conversions,reads};`;
  const entered = vi.fn(), converted = vi.fn();
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 2; cycle++) {
    const execution = run(source, {snapshot, extensions: extension ? [] : undefined,
      budget: new Budget({arrayLength: 3}), bindings: {entered, converted}});
    await expect(execution).rejects.toMatchObject({code: "budgetExceeded", budget: "arrayLength", current: 4});
    expect(entered).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();
    snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(await run(source, {snapshot, extensions: extension ? [] : undefined,
    budget: new Budget({arrayLength: 16}), bindings: {entered, converted}})).toMatchObject({ok: true,
      returnValue: {a: 1, keys: "b,c,d", traps: 1, lengths: 1, conversions: 1, reads: 4}});
  expect(entered).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();
});

it.each([false, true])("retains successive rest getters and exclusions (extension=%s)", async extension => {
  const source = `prefix();let log='';const shared={},symbol=Symbol('s');
    const input={get skip(){log+='s';return 0;},get a(){log+='a';mark(1);return shared;},get b(){log+='b';mark(2);delete input.c;input.extra=9;return shared;},c:3,[symbol]:shared};
    Object.defineProperty(input,'hidden',{value:8});Object.defineProperty(input,'__proto__',{value:shared,enumerable:true});
    const {skip,...result}=input;return {log,alias:result.a===shared&&result.b===shared&&result[symbol]===shared,
      missing:!Object.hasOwn(result,'skip')&&!Object.hasOwn(result,'c')&&!Object.hasOwn(result,'extra')&&!Object.hasOwn(result,'hidden'),
      data:Object.hasOwn(result,'__proto__')&&result.__proto__===shared,prototype:Object.getPrototypeOf(result)===Object.prototype};`;
  const expected = {ok: true, returnValue: {log: "sab", alias: true, missing: true, data: true, prototype: true}};
  const prefix = vi.fn();let snapshot: RunSnapshot | undefined;
  for (const point of [1, 2]) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, extensions: extension ? [] : undefined, bindings: {
      prefix, mark: declareHostOperation((n: number) => {
        if (n < point) throw new Error("Repeated rest getter");
        if (n === point) entered.resolve();
      }, "re-issue")}});
    await Promise.race([entered.promise, execution.then(() => {throw new Error("Missing rest checkpoint");})]);
    try {await execution.pause();snapshot = JSON.parse(await dump(execution));}
    finally {execution.resume();expect(await execution).toMatchObject(expected);}
  }
  expect(await run(source, {snapshot, extensions: extension ? [] : undefined,
    bindings: {prefix, mark: () => {throw new Error("Repeated rest getter");}}})).toMatchObject(expected);
  expect(prefix).toHaveBeenCalledOnce();
});

it.each(["declaration", "assignment", "parameter", "loop", "catch", "nested"])("retains rest copying in a %s", async mode => {
  const operations: Record<string, string> = {
    declaration: "const {...rest}=input;destination.rest=rest;",
    assignment: "({...address().rest}=input);",
    parameter: "function consume({...rest}){destination.rest=rest;}consume(input);",
    loop: "for(const {...rest} of [input])destination.rest=rest;",
    catch: "try{throw input;}catch({...rest}){destination.rest=rest;}",
    nested: "const {outer:{...rest}}={outer:input};destination.rest=rest;"
  };
  const source = `let calls=0,addresses=0;const shared={},destination={};
    function address(){addresses++;prepared();return destination;}
    const input={get a(){calls++;mark();return shared;},b:shared};${operations[mode]}
    return {calls,addresses,alias:destination.rest.a===shared&&destination.rest.b===shared};`;
  const expected = {ok: true, returnValue: {calls: 1, addresses: mode === "assignment" ? 1 : 0, alias: true}};
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {prepared: () => {}, mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;let snapshot: RunSnapshot;
  try {await execution.pause();snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume();expect(await execution).toMatchObject(expected);}
  expect(await run(source, {snapshot, bindings: {
    prepared: () => {throw new Error("Repeated assignment reference");},
    mark: () => {throw new Error("Repeated rest getter");}
  }})).toMatchObject(expected);
});

it.each([false, true])("retains rest traps across small execution slices (extension=%s)", async extension => {
  const source = `let log='';const shared={};
    function source(){log+='s';return new Proxy({get a(){log+='g';return shared;}},{
      ownKeys(t){log+='k';return Reflect.ownKeys(t);},getOwnPropertyDescriptor(t,k){log+='d';return Reflect.getOwnPropertyDescriptor(t,k);},
      get(t,k,r){log+='v';return Reflect.get(t,k,r);}});}
    const {...rest}=source();return {log,alias:rest.a===shared};`;
  let snapshot: RunSnapshot | undefined, result;
  for (let slice = 0; slice < 160; slice++) {
    const execution = run(source, {snapshot, extensions: extension ? [] : undefined, budget: new Budget({maxSteps: 3})});
    try {result = await execution;break;} catch (error) {expect(error).toMatchObject({budget: "steps"});}
    snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: {log: "skdvg", alias: true}});
});

it("preserves computed symbol exclusions and abrupt rest completion", async () => {
  const source = `let log='';const symbol=Symbol(),reason={};const input={
    get [symbol](){log+='s';return 1;},get a(){log+='a';mark();throw reason;},get b(){log+='unexpected';return 2;}};
    function key(){log+='k';prepared();return symbol;}
    try{const {[key()]:skip,...rest}=input;}catch(error){return {same:error===reason,log};}`;
  const expected = {ok: true, returnValue: {same: true, log: "ksa"}};
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {prepared: () => {}, mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;let snapshot: RunSnapshot;
  try {await execution.pause();snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume();expect(await execution).toMatchObject(expected);}
  expect(await run(source, {snapshot, bindings: {prepared: () => {throw new Error("Repeated key");},
    mark: () => {throw new Error("Repeated getter");}}})).toMatchObject(expected);
});

it.each(["17", "true", "'ab'"])("copies primitive rest source %s", async input => {
  expect(await run(`const {...rest}=${input};return rest;`)).toMatchObject({ok: true, returnValue: input === "'ab'" ? {0: "a", 1: "b"} : {}});
});

it("rejects invalid rest targets, positions and call ownership", async () => {
  const {restore} = await import("./restore.js");
  const source = "const input={get a(){mark();return 1;},b:2};const {...rest}=input;return rest;";
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;let snapshot: RunSnapshot;
  try {await execution.pause();snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume();expect(await execution).toMatchObject({ok: true, returnValue: {a: 1, b: 2}});}
  for (const mutation of ["target", "missing target", "phase", "index", "duplicate", "key type", "property", "call frame", "AST position"]) {
    const wire = structuredClone(snapshot);
    const owner = Object.values(wire.heap!).find((node: any) => Object.values(node.expressionStates ?? {}).some((entry: any) => entry.kind === "object-rest")) as any;
    const progress = Object.values(owner.expressionStates).find((entry: any) => entry.kind === "object-rest") as any;
    if (mutation === "target") progress.target = 1;
    else if (mutation === "missing target") delete progress.target;
    else if (mutation === "phase") progress.phase = "finished";
    else if (mutation === "index") progress.index = progress.keys.length;
    else if (mutation === "duplicate") progress.keys[1] = progress.keys[0];
    else if (mutation === "key type") progress.keys[0] = 7;
    else if (mutation === "property") delete progress.property;
    else if (mutation === "call frame") delete progress.call.frame;
    else {
      const id = Object.keys(owner.expressionStates).find(id => owner.expressionStates[id] === progress)!;
      const parent = Object.keys(owner.expressionStates).find(id => owner.expressionStates[id].kind === "object-pattern")!;
      delete owner.expressionStates[id];owner.expressionStates[parent] = progress;
    }
    expect(() => restore(wire, {source}), mutation).toThrow();
  }
});
