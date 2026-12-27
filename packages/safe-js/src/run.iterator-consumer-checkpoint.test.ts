import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

async function checkpoint(source: string, expected: unknown, point = 1, snapshot?: RunSnapshot): Promise<RunSnapshot> {
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number = 1) => {
    if (index < point) throw new Error("Repeated completed consumer work");
    if (index === point) entered.resolve();
  }, "re-issue")}});
  await Promise.race([entered.promise, execution.then(() => {throw new Error("Finished before checkpoint");})]);
  try {await execution.pause(); return JSON.parse(await dump(execution));}
  finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: expected});}
}

async function resume(source: string, expected: unknown, snapshot: RunSnapshot): Promise<void> {
  expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {
    throw new Error("Repeated completed consumer work");
  }, "re-issue")}})).toMatchObject({ok: true, returnValue: expected});
}

it.each([
  {method: "forEach", expression: "undefined", expected: undefined},
  {method: "some", expression: "v === 2", expected: true},
  {method: "every", expression: "v < 3", expected: true},
  {method: "find", expression: "v === 2", expected: 2},
  {method: "reduce", expression: "a + v", expected: 3}
])("recaptures %s through successive callbacks", async ({method, expression, expected}) => {
  const source = `const values = [1, 2].values(); return values.${method}(${method === "reduce" ? "(a, v, i)" : "(v, i)"} => {mark(i + 1); return ${expression}}, 0);`;
  let snapshot = await checkpoint(source, expected);
  snapshot = await checkpoint(source, expected, 2, snapshot);
  await resume(source, expected, snapshot);
});

it("recaptures toArray through successive generator yields", async () => {
  const source = "function* values(){mark(1);yield 1;mark(2);yield 2} return values().toArray();";
  let snapshot = await checkpoint(source, [1, 2]);
  snapshot = await checkpoint(source, [1, 2], 2, snapshot);
  await resume(source, [1, 2], snapshot);
});

it.each(["next", "done", "value", "return"])("never looks up a replaced %s getter again", async key => {
  const source = `const it = {next(){return result},return(){return {}}};
    const result = {done:false, value:1}; const target = ${key === "next" || key === "return" ? "it" : "result"};
    Object.defineProperty(target, "${key}", {configurable:true,get(){
      Object.defineProperty(target, "${key}", {get(){throw 99}}); mark();
      return ${key === "next" ? "function(){return result}" : key === "return" ? "function(){return {}}" : key === "done" ? "false" : "1"};
    }}); return Iterator.prototype.includes.call(it, 1);`;
  const snapshot = await checkpoint(source, true);
  await resume(source, true, snapshot);
  await resume(source, true, snapshot);
});

it.each([
  "it.includes(1)", "Iterator.prototype.includes.call(it, 1)",
  "Iterator.prototype.includes.apply(it, [1])", "Reflect.apply(Iterator.prototype.includes, it, [1])",
  "Iterator.prototype.includes.bind(it, 1)()", "(new Proxy(Iterator.prototype.includes, {})).call(it, 1)"
])("preserves consumer progress through %s", async expression => {
  const source = `const it = {next(){mark(); return {value:1}},return(){return {}}};
    Object.setPrototypeOf(it, Iterator.prototype); function finish(){return ${expression}} return finish();`;
  const snapshot = await checkpoint(source, true);
  await resume(source, true, snapshot);
});

it("preserves nested native consumer calls", async () => {
  const source = `const inner = {next(){mark();return {value:2}},return(){return {}}};
    return [0].values().some(Iterator.prototype.includes.bind(inner, 2));`;
  const snapshot = await checkpoint(source, true);
  await resume(source, true, snapshot);
});

it.each(["null", '() => {throw new TypeError("callback")}' ])("preserves the original error during iterator closing: %s", async callback => {
  const source = `const it = {next(){return {value:1}},get return(){mark();return () => {throw 8}}};
    try {Iterator.prototype.some.call(it, ${callback})} catch(e){return e instanceof TypeError}`;
  const snapshot = await checkpoint(source, true);
  await resume(source, true, snapshot);
});

it.each([
  {name: "factory", body: "for (const x of it) {throw x} return 7;"},
  {name: "next", body: "for (const x of it) {throw x} return 7;"},
  {name: "spread", body: "return [...it].length + 7;"},
  {name: "pattern", body: "const [value] = it; return value === undefined ? 7 : 0;"},
  {name: "delegate", body: "function* values(){yield* it} return values().next().done ? 7 : 0;"}
])("preserves a consumer used as an iterator $name operation", async ({name, body}) => {
  const source = `const inner = {next(){mark(); return {done:true}}};
    const collect = Iterator.prototype.toArray.bind(inner);
    ${name === "factory" ? "Array.prototype.next = () => ({done:true}); const it = {[Symbol.iterator]:collect};"
      : "Array.prototype.done = true; const it = {next:collect,[Symbol.iterator](){return this}};"}
    ${body}`;
  const snapshot = await checkpoint(source, 7);
  await resume(source, 7, snapshot);
});


it.each(["next", "done", "value", "return"])("retains a deleted Proxy %s trap", async key => {
  const source = `const raw = {next(){return result},return(){return {}}};
    const target = {done:false,value:1}; const handler = {get(target,key,receiver){
      if(key === "${key}"){delete this.get;mark()} return Reflect.get(target,key,receiver)
    }}; const result = ${key === "done" || key === "value" ? "new Proxy(target,handler)" : "target"};
    const it = ${key === "next" || key === "return" ? "new Proxy(raw,handler)" : "raw"};
    return Iterator.prototype.includes.call(it, 1);`;
  const snapshot = await checkpoint(source, true);
  await resume(source, true, snapshot);
});

it.each(["done", "value"])("checks frozen result invariants after restoring a %s trap", async key => {
  const source = `const it = {next(){return new Proxy(Object.freeze({done:false,value:1}),{
    get(target,key,receiver){if(key === "${key}"){delete this.get;mark();return 9}
      return Reflect.get(target,key,receiver)}
  })}}; try {Iterator.prototype.includes.call(it,1)}catch(e){return e instanceof TypeError}`;
  const snapshot = await checkpoint(source, true);
  await resume(source, true, snapshot);
});

it.each([false,true])("delivers cancellation to consumer callbacks (caught=%s)", async caught => {
  const source = `const log=[];const it={next(){return {value:1}},return(){log.push("close");return {}}};
    try{Iterator.prototype.some.call(it,()=>{try{mark();log.push("missed")}
      ${caught ? 'catch(e){log.push(e.message)}' : ''}finally{log.push("finally")}return true})}
    catch(e){log.push("outer:"+e.message)}return log;`;
  const entered = Promise.withResolvers<void>();
  const controller = new AbortController();
  const original = run(source, {signal: controller.signal, bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  const outcome = original.then(result => result, error => ({error: String(error)}));
  await entered.promise;
  let snapshot;
  try {await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {controller.abort(new Error("stop")); original.resume();}
  const result = await outcome;
  const expected = {ok:true, returnValue:caught ? ["stop", "finally", "close"] : ["finally", "close", "outer:stop"]};
  expect(result).toMatchObject(expected);
  expect(await run(source, {snapshot, signal: AbortSignal.abort(new Error("stop")),
    bindings: {mark: declareHostOperation(() => {throw new Error("Repeated consumer work")}, "re-issue")}})).toMatchObject(expected);
});

it("retains collected values and completed work within the remaining budget", async () => {
  const source = 'function* values(){let sum=0;for(let i=0;i<1000;i++)sum+=i;yield "x".repeat(8000);mark();yield sum} return values().toArray().map(x=>typeof x === "string" ? x.length : x);';
  const expected = [8000, 499500];
  const snapshot = await checkpoint(source, expected);
  const bindings = {mark: declareHostOperation(() => {throw new Error("Repeated consumer work")}, "re-issue")};
  expect(await run(source, {snapshot, bindings, budget: new Budget({maxSteps:150})})).toMatchObject({ok:true, returnValue:expected});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize:7000})})).rejects.toMatchObject({code:"budgetExceeded"});
});
