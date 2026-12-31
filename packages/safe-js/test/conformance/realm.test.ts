import { expect, it } from "vitest";
import { SandboxError } from "../../dist/interp/budget.js";
import { isSandboxPromise } from "../../dist/interp/values.js";
import { createTest262Realm } from "./realm.js";

it("shares lexical state across scripts but isolates test realms", async () => {
  const first = createTest262Realm();
  const second = createTest262Realm();
  try {
    await first.evaluate("let retained=7;Object.prototype.marker=1");
    expect(await first.evaluate("retained")).toMatchObject({ status: "normal", value: 7 });
    expect(await second.evaluate('[typeof retained,({}).marker]'))
      .toMatchObject({ status: "normal", value: ["undefined", undefined] });
  } finally { await first.dispose(); await second.dispose(); }
});

it("distinguishes parse and runtime errors without losing the thrown value", async () => {
  const realm = createTest262Realm();
  try {
    expect(await realm.evaluate("globalThis.touched=true;return 1"))
      .toMatchObject({ status: "throw", phase: "parse", error: { name: "SyntaxError" } });
    expect(await realm.evaluate("typeof touched")).toMatchObject({ status: "normal", value: "undefined" });
    expect(await realm.evaluate("globalThis.touched=true;throw 42"))
      .toEqual({ status: "throw", phase: "runtime", error: 42 });
    expect(await realm.evaluate("touched")).toMatchObject({ status: "normal", value: true });
  } finally { await realm.dispose(); }
});

it("uses the built runtime and does not classify its resource limit as a guest negative-test error", async () => {
  const realm = createTest262Realm({ maxSteps: 10 });
  try {
    const result = await realm.evaluate("while(true){}");
    expect(result).toMatchObject({ status: "host-error" });
    expect(result.status === "host-error" && result.error).toBeInstanceOf(SandboxError);
  } finally { await realm.dispose(); }
});

it("cancels pending work and refuses evaluation after disposal", async () => {
  const realm = createTest262Realm();
  const result = await realm.evaluate("async function pending(){await new Promise(()=>{})} pending()");
  if (result.status !== "normal" || !isSandboxPromise(result.value)) throw new Error("Missing Promise");
  const outcome = result.value.promise.then(() => "fulfilled", () => "rejected");
  await realm.dispose();
  expect(await outcome).toBe("rejected");
  await realm.dispose();
  expect(await realm.evaluate("1")).toMatchObject({ status: "host-error" });
});

it("provides ordinary non-enumerable host bindings and same-realm evalScript", async () => {
  const realm = createTest262Realm();
  try {
    expect(await realm.evaluate(`let retained=7;
      [$262.global===globalThis,Object.getPrototypeOf($262)===Object.prototype,
       $262.evalScript("retained++"),retained,
       Object.getOwnPropertyDescriptor(globalThis,"$262").enumerable,
       Object.getOwnPropertyDescriptor(globalThis,"$262").writable,
       Object.getOwnPropertyDescriptor(globalThis,"print").configurable]`))
      .toMatchObject({ status: "normal", value: [true, true, 7, 8, false, true, true] });
  } finally { await realm.dispose(); }
});

it("creates independent child realms with their own host API", async () => {
  const realm = createTest262Realm();
  try {
    expect(await realm.evaluate(`let retained=7;const child=$262.createRealm();
      [child.global!==globalThis,child.evalScript("typeof retained"),
       child.evalScript("$262.global===globalThis"),child.evalScript("Object")!==Object]`))
      .toMatchObject({ status: "normal", value: [true, "undefined", true, true] });
  } finally { await realm.dispose(); }
});

it("propagates primitive evalScript throws to the guest caller", async () => {
  const realm = createTest262Realm();
  try {
    expect(await realm.evaluate('try{$262.evalScript("throw 42")}catch(error){error}'))
      .toMatchObject({ status: "normal", value: 42 });
  } finally { await realm.dispose(); }
});

it("converts printed arguments using guest semantics", async () => {
  const messages: string[] = [];
  const realm = createTest262Realm({}, message => { messages.push(message); });
  try {
    expect(await realm.evaluate('print({toString(){return "converted"}});print("done",42)'))
      .toMatchObject({ status: "normal" });
    expect(messages).toEqual(["converted", "done"]);
  } finally { await realm.dispose(); }
});

it("cancels work in child realms when their owning test realm is disposed", async () => {
  const realm = createTest262Realm();
  const result = await realm.evaluate('$262.createRealm().evalScript("async function pending(){await new Promise(()=>{})} pending()")');
  if (result.status !== "normal" || !isSandboxPromise(result.value)) throw new Error("Missing child Promise");
  const outcome = result.value.promise.then(() => "fulfilled", () => "rejected");
  await realm.dispose();
  expect(await outcome).toBe("rejected");
});

it.each(["missing", "missing++"])("classifies an uncaught reference failure as a runtime throw: %s", async source => {
  const realm = createTest262Realm();
  try {
    expect(await realm.evaluate(source)).toMatchObject({ status: "throw", phase: "runtime" });
  } finally { await realm.dispose(); }
});

it("initializes a child realm before its Function constructor is used", async () => {
  const realm = createTest262Realm();
  try {
    expect(await realm.evaluate(`const other=$262.createRealm().global;
      const C=new other.Function();C.prototype=null;
      Object.getPrototypeOf(Array.of.call(C,1,2,3))===other.Object.prototype`))
      .toMatchObject({ status: "normal", value: true });
  } finally { await realm.dispose(); }
});

it("shares the test's work allowance across child realms", async () => {
  const realm = createTest262Realm({ maxSteps: 1000 });
  try {
    expect(await realm.evaluate('$262.createRealm().evalScript("for(let i=0;i<150;i++){}");$262.createRealm().evalScript("for(let i=0;i<150;i++){}");1'))
      .toMatchObject({ status: "host-error", error: { code: "budgetExceeded", budget: "steps" } });
  } finally { await realm.dispose(); }
});

it("detaches only guest ArrayBuffers and rejects other objects without coercion", async () => {
  const realm = createTest262Realm();
  try {
    expect(await realm.evaluate(`const buffer=new ArrayBuffer(4);const view=new Uint8Array(buffer);
      const result=$262.detachArrayBuffer(buffer);$262.detachArrayBuffer(buffer);
      let wrong=false;try{$262.detachArrayBuffer({valueOf(){throw 42}})}catch(error){wrong=error instanceof TypeError}
      [buffer.byteLength,view.length,result,wrong]`))
      .toMatchObject({ status: "normal", value: [0, 0, undefined, true] });
  } finally { await realm.dispose(); }
});

it("exposes unavailable garbage collection as an explicit throwing host helper", async () => {
  const realm = createTest262Realm();
  try {
    expect(await realm.evaluate('let threw=false;try{$262.gc()}catch(error){threw=true};[typeof $262.gc,threw]'))
      .toMatchObject({ status: "normal", value: ["function", true] });
  } finally { await realm.dispose(); }
});
