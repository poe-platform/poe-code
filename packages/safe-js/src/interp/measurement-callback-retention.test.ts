import { setImmediate } from "node:timers/promises";
import { expect, it } from "vitest";
import { registerIndexedClosureCaptures } from "./indexed-closure-captures.js";
import { intrinsicDataRoots } from "./intrinsic-data-roots.js";
import { DeferredFunction } from "./deferred-function.js";
import { scopeDataRoots } from "./scope-data-roots.js";
import { setSandboxPrototype } from "./object-model.js";
import { createSandboxBox } from "./boxed.js";
import { createSandboxClosure, createSandboxMap, createSandboxSet, createSandboxRegex, createSandboxPromise, getPromiseProperties, getRegexProperties, measureSandboxData, type SandboxValue } from "./values.js";

function fixture(kind: "arguments" | "intrinsic" | "options" | "captures" | "map" | "set" | "typed" | "boxed" | "prototype" | "regex" | "promise", fails: boolean) {
  const payload = { text: "payload" };
  const root = {};
  let append!: (value: SandboxValue) => void;
  const observer = createSandboxClosure({ call: () => undefined });
  const failure = new Error("collection failed");
  const captured = kind === "captures"
    ? [payload, ...Array.from({ length: 15 }, () => ({ text: "other" }))]
    : undefined;
  registerIndexedClosureCaptures(observer, callback => {
    append = callback;
    // These roots were already visited. Keep the oldest positive cache entry
    // weakly observed across both successful completion and provider failure.
    for (const value of captured ?? []) callback(value);
    if (fails) throw failure;
  });
  if (kind === "arguments")
    scopeDataRoots.set(root, { arguments: {
      read: () => undefined,
      capture: () => ({ units: 0, iterator: Symbol.iterator, references: [payload] })
    } });
  if (kind === "intrinsic") intrinsicDataRoots.set(root, { target: payload, values: [payload] });
  const options = { ignoreClosures: false };
  const reference = new WeakRef(kind === "options" ? options : payload);
  const roots = kind === "map" ? [createSandboxMap([[payload, observer]])]
    : kind === "set" ? [createSandboxSet([payload, observer])]
    : kind === "typed" ? [Object.assign(new Uint8Array(), {payload, observer})]
    : kind === "boxed" ? [Object.assign(createSandboxBox(1), {payload, observer})] : [...(captured ?? [root]), observer];
  if (kind === "regex") {
    const regex = createSandboxRegex("a");
    regex.lastIndex = payload;
    getRegexProperties(regex).observer = observer;
    roots.splice(0, roots.length, regex);
  }
  if (kind === "promise") {
    const promise = createSandboxPromise(Promise.resolve(undefined), {trackReplay: false});
    Object.assign(getPromiseProperties(promise), {payload, observer});
    roots.splice(0, roots.length, promise);
  }
  if (kind === "prototype") {
    let prototype: object = {observer};
    for (let index = 0; index < 64; index++) {
      const owner = [payload];
      setSandboxPrototype(owner, prototype);
      prototype = owner;
    }
    roots.splice(0, roots.length, prototype);
  }
  if (fails) expect(() => measureSandboxData(roots, options)).toThrow(failure);
  else measureSandboxData(roots, options);
  return { append, reference };
}

async function collect() {
  for (let pass = 0; pass < 8; pass++) {
    await setImmediate();
    global.gc!();
  }
}

// Run with --pool=forks --execArgv=--expose-gc. The saved callback deliberately
// stays live across collection; it must not retain a completed walk's inputs.
it.skipIf(typeof global.gc !== "function").each([
  { kind: "arguments" as const, fails: false },
  { kind: "arguments" as const, fails: true },
  { kind: "intrinsic" as const, fails: false },
  { kind: "intrinsic" as const, fails: true },
  { kind: "options" as const, fails: false },
  { kind: "options" as const, fails: true },
  { kind: "captures" as const, fails: false },
  { kind: "captures" as const, fails: true },
  { kind: "map" as const, fails: false },
  { kind: "map" as const, fails: true },
  { kind: "set" as const, fails: false },
  { kind: "set" as const, fails: true },
  { kind: "typed" as const, fails: false },
  { kind: "typed" as const, fails: true },
  { kind: "boxed" as const, fails: false },
  { kind: "boxed" as const, fails: true },
  { kind: "prototype" as const, fails: false },
  { kind: "prototype" as const, fails: true },
  { kind: "regex" as const, fails: false },
  { kind: "regex" as const, fails: true },
  { kind: "promise" as const, fails: false },
  { kind: "promise" as const, fails: true }
])("releases $kind after measurement (fails=$fails)", async ({ kind, fails }) => {
  const { append, reference } = fixture(kind, fails);
  const control = {};
  const controlReference = new WeakRef(control);
  await collect();
  expect(controlReference.deref()).toBe(control);
  expect(reference.deref()).toBeUndefined();
  expect(() => append("late input")).not.toThrow();
  expect(measureSandboxData(["fresh"])).toBe(5);
});

function deliverLate(append: (value: SandboxValue) => void) {
  const payload = { text: "late payload" };
  append(payload);
  return new WeakRef(payload);
}

it.skipIf(typeof global.gc !== "function")("does not retain values sent through a completed callback", async () => {
  const { append } = fixture("arguments", false);
  const reference = deliverLate(append);
  await collect();
  expect(reference.deref()).toBeUndefined();
  expect(() => append("still callable")).not.toThrow();
});

function emptyDeferredClosure() {
  // Keep the returned call callback outside the initializer payload's lexical
  // scope, so only the pending collector can retain that payload.
  return createSandboxClosure({ call: () => undefined });
}

function resolvedDeferredFixture() {
  const payload = { text: "initializer capture" };
  const pending = new DeferredFunction(
    emptyDeferredClosure,
    append => append(payload)
  );
  return { closure: pending.resolve(), reference: new WeakRef(payload) };
}

it.skipIf(typeof global.gc !== "function")("releases initializer captures while a materialized function stays live", async () => {
  const { closure, reference } = resolvedDeferredFixture();
  await collect();
  expect(reference.deref()).toBeUndefined();
  expect(measureSandboxData([closure])).toBe(1);
});

function deferredReferences(resolved: boolean) {
  const pending = new DeferredFunction(
    () => createSandboxClosure({ call: () => undefined }),
    () => {}
  );
  const reference = new WeakRef(pending.root);
  const closure = resolved ? new WeakRef(pending.resolve()) : undefined;
  measureSandboxData([pending.root]);
  return { reference, closure };
}

it.skipIf(typeof global.gc !== "function").each([false, true])("releases deferred roots and function carriers (resolved=%s)", async resolved => {
  const { reference, closure } = deferredReferences(resolved);
  await collect();
  expect(reference.deref()).toBeUndefined();
  expect(closure?.deref()).toBeUndefined();
});
