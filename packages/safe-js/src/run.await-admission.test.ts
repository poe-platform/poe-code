import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run} from "./index.js";

it.each([false, true].flatMap(extension => [false, true].map(rejected => ({extension, rejected}))))(
  "preserves an admitted promise result after restoration (extension=$extension, rejected=$rejected)",
  async ({extension, rejected}) => {
    const source = `const saved = Promise.${rejected ? "reject" : "resolve"}("x".repeat(256)); saved.catch(() => {});
      await wait(); try { return (await saved).length; } catch (value) { return value.length; }`;
    const ready = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    const extensions = extension ? [] : undefined;
    const original = run(source, {extensions, bindings: {wait: declareHostOperation(() => {
      ready.resolve(); return gate.promise;
    }, "re-issue")}});
    let snapshot;
    try {
      await ready.promise;
      await original.pause();
      snapshot = JSON.parse(await dump(original));
    } finally {gate.resolve(); original.resume(); await original;}
    for (let cycle = 0; cycle < 2; cycle++) expect(await run(source, {extensions, snapshot: structuredClone(snapshot),
      budget: new Budget({stringLength: 128}), bindings: {wait: declareHostOperation(async () => {}, "re-issue")}}))
      .toMatchObject({ok: true, returnValue: 256});
  }
);

it.each([false, true].flatMap(extension => [false, true].map(asynchronous => ({extension, asynchronous}))))(
  "preserves host diagnostics at await (extension=$extension, asynchronous=$asynchronous)", async ({extension, asynchronous}) => {
    const source = "try { await read(); } catch (error) { return [error.name, error.message.length, error instanceof TypeError]; }";
    expect(await run(source, {extensions: extension ? [] : undefined, budget: new Budget({stringLength: 128}), bindings: {
      read: () => {const error = new TypeError("x".repeat(256)); if (asynchronous) return Promise.reject(error); throw error;}
    }})).toMatchObject({ok: true, returnValue: ["TypeError", 256, true]});
  }
);

it.each([
  "await Promise.all([saved]).then(values => values[0])",
  "await Promise.allSettled([saved]).then(values => values[0].value)",
  "await Promise.any([saved])",
  "await Promise.any([Promise.reject(saved)]).catch(error => error.errors[0])",
  "await Promise.race([saved])",
  "await Promise.resolve(saved)",
  "await Promise.reject(saved)",
  "await new Promise(resolve => resolve(saved))",
  "await new Promise((_, reject) => reject(saved))",
  "await (async () => saved)()",
  "await (async () => {throw saved;})()",
  "await Promise.resolve().then(() => saved)",
  "await Promise.resolve().then(() => {throw saved;})"
])("preserves admitted data through %s", async expression => {
  const source = `const saved = "x".repeat(256); await wait(); try {return (${expression}).length;} catch(value) {return value.length;}`;
  const ready = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
  const original = run(source, {bindings: {wait: declareHostOperation(() => {ready.resolve();return gate.promise;}, "re-issue")}});
  let snapshot;
  try {await ready.promise;await original.pause();snapshot = JSON.parse(await dump(original));}
  finally {gate.resolve();original.resume();await original;}
  expect(await run(source, {snapshot, budget: new Budget({stringLength: 128}),
    bindings: {wait: declareHostOperation(async () => {}, "re-issue")}})).toMatchObject({ok: true, returnValue: 256});
});

it.each(["thenable", "adoption"].flatMap(kind => [false, true].map(rejected => ({kind, rejected}))))(
  "preserves admitted data through a restored $kind (rejected=$rejected)", async ({kind, rejected}) => {
    const callback = `${rejected ? "reject" : "resolve"}`;
    const source = `const saved = "x".repeat(256); let finish;
      const inner = ${kind === "thenable" ? `Promise.resolve({then(resolve,reject){finish=${callback};ready();}})`
        : `new Promise((resolve,reject)=>{finish=${callback};ready();})`};
      const outer = ${kind === "adoption" ? "new Promise(resolve => resolve(inner))" : "inner"};
      await wait(); finish(saved); try {return (await outer).length;} catch(value) {return value.length;}`;
    const ready = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    const original = run(source, {bindings: {ready: () => ready.resolve(), wait: declareHostOperation(() => gate.promise, "re-issue")}});
    let snapshot;
    try {await ready.promise;await original.pause();snapshot = JSON.parse(await dump(original));}
    finally {gate.resolve();original.resume();await original;}
    expect(await run(source, {snapshot, budget: new Budget({stringLength: 128}),
      bindings: {ready: () => {throw new Error("Repeated readiness callback");}, wait: declareHostOperation(async () => {}, "re-issue")}}))
      .toMatchObject({ok: true, returnValue: 256});
  }
);

it.each([
  {source: "return await Promise.allSettled([1]);", limits: {stringLength: 8}, budget: "stringLength", current: 9},
  {source: "return await Promise.any([]);", limits: {stringLength: 8}, budget: "stringLength", current: 14},
  {source: "return await Promise.all([1, 2]);", limits: {arrayLength: 1}, budget: "arrayLength", current: 2},
  {source: "return await Promise.resolve('x'.repeat(129));", limits: {stringLength: 128}, budget: "stringLength", current: 129},
  {source: "return await read();", limits: {stringLength: 128}, budget: "stringLength", current: 129}
])("checks new output admissions for $source", async ({source, limits, budget, current}) => {
  await expect(run(source, {budget: new Budget(limits), bindings: {read: async () => "x".repeat(129)}}))
    .rejects.toMatchObject({code: "budgetExceeded", budget, current});
});
