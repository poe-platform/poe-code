import {validateDumpEnvelope, SnapshotValidationError} from "./snapshot/validation.js";
import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {expression: 'eval("/abc/gi")', firstSlice: 60},
  {expression: 'Function("return /abc/gi")()', firstSlice: 160},
  {expression: '(0,eval)("/abc/gi")', firstSlice: 60},
  {expression: 'await (async function(){}).constructor("return /abc/gi")()', firstSlice: 160},
  {expression: '(function*(){}).constructor("return /abc/gi")().next().value', firstSlice: 160},
  {expression: '(await (async function*(){}).constructor("return /abc/gi")().next()).value', firstSlice: 160}
])("resumes pending compilation through one-step JSON checkpoints: $expression", async ({expression, firstSlice}) => {
  const source = `let calls=0; await 0; calls++; const re=${expression}; return re.source+":"+re.flags+":"+calls;`;
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial));
  expect(await initial).toMatchObject({ok: true, returnValue: "abc:gi:1"});
  const checkpoints = new Set<string>();
  for (const maxSteps of [firstSlice, 1, 1, 1]) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps})});
    await expect(task).rejects.toMatchObject({budget: "steps"});
    const saved = await dump(task, {onFailure: "checkpoint"});
    snapshot = JSON.parse(saved);
    expect(snapshot.execution).toBeDefined();
    expect(Object.values(snapshot.heap!).some(node => node.kind === "dynamic-compilation")).toBe(true);
    expect(checkpoints.has(saved), "compiler must advance").toBe(false);
    checkpoints.add(saved);
  }
  expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: "abc:gi:1"});
  expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: "abc:gi:1"});
});

it.each(["effects++; /(/; let = ;", "effects++; /abc/; let = ;"])("restores pending syntax failure before executing eval: %s", async text => {
  const source = `let effects=0; await 0; try {eval(${JSON.stringify(text)})} catch (e) {return [effects,e.name,e.message]}`;
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial));
  const expected = await initial;
  expect(expected.returnValue).toEqual([0, "SyntaxError", expect.any(String)]);
  for (const maxSteps of [50, 1]) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps})});
    await expect(task).rejects.toMatchObject({budget: "steps"});
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect((await run(source, {snapshot})).returnValue).toEqual(expected.returnValue);
});

it.each(["source", "context"].flatMap(change => ["try", "promise"].map(catcher => ({change, catcher}))))(
  "refuses inconsistent eval $change through guest $catcher handlers", async ({change, catcher}) => {
  const source = catcher === "try" ? 'await 0; try { return eval("/abc/gi").source } catch (e) { return "caught" }'
    : 'await 0; return (async () => eval("/abc/gi").source)().catch(() => "caught")';
  const initial = run(source);
  const checkpoint: RunSnapshot = JSON.parse(await dump(initial));
  await initial;
  const paused = run(source, {snapshot: checkpoint, budget: new Budget({maxSteps: 50})});
  await expect(paused).rejects.toMatchObject({budget: "steps"});
  const snapshot: RunSnapshot = JSON.parse(await dump(paused, {onFailure: "checkpoint"}));
  const compiler = Object.values(snapshot.heap!).find(node => node.kind === "dynamic-compilation");
  if (compiler?.kind !== "dynamic-compilation" || compiler.syntax?.kind !== "eval") throw new Error("Missing eval syntax");
  if (change === "source") compiler.syntax.body = "/xyz/gi";
  else compiler.syntax.context.newTarget = !compiler.syntax.context.newTarget;
  if (change === "source") expect(() => validateDumpEnvelope(snapshot, {resume: true, source})).toThrow();
  await expect(run(source, {snapshot})).rejects.toBeInstanceOf(SnapshotValidationError);
});

it.each([
  'try {await using r = {async [Symbol.asyncDispose]() {await 0; EVAL;}};} catch (e) {return "caught"} return "done";',
  'const stack = new AsyncDisposableStack(); stack.defer(async () => {await 0; EVAL;}); try {await stack.disposeAsync()} catch (e) {return "caught"} return "done";',
  'return await Promise.resolve({then(resolve) {resolve(1); EVAL;}}).catch(() => "caught");',
  'return await Promise.resolve({then(resolve) {return Promise.resolve().then(() => {EVAL; resolve(1);})}}).catch(() => "caught");',
  'const p = Promise.resolve().then(() => EVAL); p.catch(() => {}); await 0; await 0; return "done";',
  'return await Promise.resolve().then(() => EVAL).catch(() => "caught");',
  'return await Promise.all([Promise.resolve().then(() => EVAL)]).catch(() => "caught");',
  'return await Promise.allSettled([Promise.resolve().then(() => EVAL)]);',
  'return await Promise.any([Promise.resolve().then(() => EVAL)]).catch(() => "caught");',
  'return await Promise.race([Promise.resolve().then(() => EVAL)]).catch(() => "caught");',
  'const it = {[Symbol.iterator]() {return this}, next() {return {value: 1, done: false}}, return() {EVAL; return {done: true}}}; try {for (const x of it) throw "body"} catch (e) {return "caught"}',
  'const it = {[Symbol.iterator]() {return this}, next() {return {value: 1, done: false}}, return() {EVAL; return {done: true}}}; class P extends Promise {static resolve() {throw "body"}} return await P.all(it).catch(() => "caught");'
])("propagates compiler state failures through native callback boundaries: %s", async body => {
  const source = `await 0; ${body.replace("EVAL", `eval(${JSON.stringify("/" + "a".repeat(32) + "/")})`)}`;
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial));
  await initial;
  let compiler: Extract<NonNullable<RunSnapshot["heap"]>[string], {kind: "dynamic-compilation"}> | undefined;
  for (let slice = 0; slice < 15; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: slice === 0 ? 100 : 10})});
    await expect(task).rejects.toMatchObject({budget: "steps"});
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    compiler = Object.values(snapshot.heap!).find(node => node.kind === "dynamic-compilation");
    if (compiler?.syntax?.kind === "eval") break;
  }
  if (compiler?.syntax?.kind !== "eval") throw new Error("Missing pending eval compiler");
  compiler.syntax.context.newTarget = !compiler.syntax.context.newTarget;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise(resolve => {timer = setTimeout(() => resolve("unsettled"), 200);});
    await expect(Promise.race([run(source, {snapshot}), timeout])).rejects.toBeInstanceOf(SnapshotValidationError);
  } finally {clearTimeout(timer);}
});


it.each(["all", "allSettled", "any", "race"])("propagates live native callback failures through Promise.%s", async method => {
  const error = new SnapshotValidationError("invalidState", "$", "Invalid runtime state");
  const source = `return await Promise.${method}([Promise.resolve().then(() => fail())]).catch(() => "caught");`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise(resolve => {timer = setTimeout(() => resolve("unsettled"), 200);});
    await expect(Promise.race([run(source, {bindings: {fail() {throw error;}}}), timeout])).rejects.toBe(error);
  } finally {clearTimeout(timer);}
});


it.each([
  'Object.groupBy(it, () => {throw "callback"})',
  'Map.groupBy(it, () => {throw "callback"})',
  'new WeakSet(it)',
  'new WeakMap(it)'
])("propagates native failures from iterator cleanup through %s", async operation => {
  const error = new SnapshotValidationError("invalidState", "$", "Invalid runtime state");
  const source = `const it = {[Symbol.iterator]() {return this}, next() {return {value: 1, done: false}}, return() {fail(); return {done: true}}};
    try {${operation}} catch (e) {return "caught"}`;
  await expect(run(source, {bindings: {fail() {throw error;}}})).rejects.toBe(error);
});
