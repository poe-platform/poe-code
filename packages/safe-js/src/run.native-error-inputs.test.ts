import {expect, it} from "vitest";
import {run, dump, Budget} from "./index.js";

it.each([false, true])("preserves native Error input rejections (extensions=%s)", async extensions => {
  const source = 'export default async p=>{try{await p}catch(e){return [e instanceof TypeError,e.message]}};';
  const execution = run(source, {...(extensions ? {extensions: []} : {}), entryPointArgs: [Promise.reject(new TypeError("input failed"))]});
  expect(await execution).toMatchObject({ok: true, returnValue: [true, "input failed"]});
  expect(await run(source, {...(extensions ? {extensions: []} : {}), snapshot: JSON.parse(await dump(execution))}))
    .toMatchObject({ok: true, returnValue: [true, "input failed"]});
});

it.each([false, true].flatMap(extensions => ["direct", "fulfilled", "rejected"].map(mode => ({extensions,mode}))))(
  "copies native Error graphs across $mode input and recovery (extensions=$extensions)", async ({extensions,mode}) => {
    const cause = new RangeError("root");
    const error = new AggregateError([cause, cause], "outer", {cause});
    Object.defineProperty(error, "details", {value: {n: 3}, enumerable: true});
    const value = mode === "direct" ? error : mode === "fulfilled" ? Promise.resolve(error) : Promise.reject(error);
    const source = `export default async input => {
      const e=await Promise.resolve(input).then(x=>x,e=>e);
      return [e instanceof AggregateError,e.message,e.cause instanceof RangeError,e.cause.message,
        e.errors[0]===e.cause,e.errors[1]===e.cause,e.details.n];
    };`;
    const original = run(source, {...(extensions ? {extensions: []} : {}), entryPointArgs: [value]});
    const expected = {ok: true, returnValue: [true,"outer",true,"root",true,true,3]};
    expect(await original).toMatchObject(expected);
    expect(await run(source, {...(extensions ? {extensions: []} : {}), snapshot: JSON.parse(await dump(original))})).toMatchObject(expected);
  }
);

it.each([false, true])("preserves cyclic Error data and copies it before execution (extensions=%s)", async extensions => {
  const error = new TypeError("before") as TypeError & {self?: unknown; details?: unknown};
  error.self = error;
  const metadata = {n: 1};
  error.details = metadata;
  const source = 'export default e=>[e instanceof TypeError,e.message,e.self===e,e.details.n];';
  const original = run(source, {...(extensions ? {extensions: []} : {}), entryPointArgs: [error]});
  error.message = "after"; metadata.n = 2;
  expect(await original).toMatchObject({ok: true, returnValue: [true,"before",true,1]});
  expect(await run(source, {...(extensions ? {extensions: []} : {}), snapshot: JSON.parse(await dump(original))}))
    .toMatchObject({ok: true, returnValue: [true,"before",true,1]});
});

it("does not invoke Error data accessors while importing", async () => {
  let reads = 0;
  const error = new Error("message");
  Object.defineProperty(error, "details", {get() {reads++; return 3;}});
  await expect(run("export default e=>e.details;", {extensions: [], entryPointArgs: [error]}))
    .rejects.toThrow("Error accessor properties cannot be copied as data");
  expect(reads).toBe(0);
});

it("uses an Error's own name for synthesized diagnostics without invoking its stack accessor", async () => {
  const error = Object.assign(new TypeError("bad"), {name: "Custom"});
  let reads = 0;
  Object.defineProperty(error, "stack", {get() {reads++; return "host stack";}, configurable: true});
  const source = "export default e=>[e instanceof TypeError,e.name,e.message,e.stack];";
  const original = run(source, {extensions: [], entryPointArgs: [error]});
  const expected = {ok: true, returnValue: [true,"Custom","bad","Custom: bad"]};
  expect(await original).toMatchObject(expected);
  expect(await run(source, {extensions: [], snapshot: JSON.parse(await dump(original))})).toMatchObject(expected);
  expect(reads).toBe(0);
});

it.each([false, true])("charges Error input property names to the string budget (extensions=%s)", async extensions => {
  const error = new Error("x");
  delete error.stack;
  for (const key of ["k".repeat(100), Symbol("k".repeat(100))]) {
    Object.defineProperty(error, key, {value: 1, enumerable: true, configurable: true});
    await expect(run("export default () => 1;", {...(extensions ? {extensions: []} : {}), entryPointArgs: [error], budget: new Budget({stringLength: 16})})
      .then(result => result.ok ? result.returnValue : result.error))
      .rejects.toMatchObject({budget: "stringLength", current: 100, limit: 16});
    Reflect.deleteProperty(error, key);
  }
});

it.each(["freeze", "seal", "preventExtensions"] as const)("preserves native Error %s state across recovery", async operation => {
  const error = Object[operation](new TypeError("fixed"));
  const expected = [false, operation !== "preventExtensions", operation === "freeze"];
  const source = 'export default e=>[Object.isExtensible(e),Object.isSealed(e),Object.isFrozen(e)];';
  const original = run(source, {extensions: [], entryPointArgs: [error]});
  expect(await original).toMatchObject({ok: true, returnValue: expected});
  expect(await run(source, {extensions: [], snapshot: JSON.parse(await dump(original))}))
    .toMatchObject({ok: true, returnValue: expected});
});

it.each([false, true])("exports imported Error arguments back to host operations (extensions=%s)", async extensions => {
  const error = new TypeError("message", {cause: new Error("cause")});
  const source = "export default e=>inspect(e);";
  expect(await run(source, {...(extensions ? {extensions: []} : {}), entryPointArgs: [error], bindings: {
    inspect: (e: TypeError) => [e instanceof TypeError,e.message,e.cause instanceof Error,(e.cause as Error).message]
  }})).toMatchObject({ok: true, returnValue: [true,"message",true,"cause"]});
});
