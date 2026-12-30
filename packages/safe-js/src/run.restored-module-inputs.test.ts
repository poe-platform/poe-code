import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([undefined, "module"] as const)("does not reread saved data exports on restore (sourceType=%s)", async sourceType => {
  let reads = 0;
  const pending = Promise.withResolvers<void>();
  const modules = {host: {
    get value() {reads++; return 7;},
    wait: declareHostOperation(() => pending.promise, "re-issue")
  }};
  const source = `import {value,wait} from "host"; await wait(); ${sourceType === "module" ? "export const result=value" : "return value"}`;
  const original = run(source, {sourceType, modules});
  try {
    const snapshot = JSON.parse(await dump(original));
    expect(reads).toBe(1);
    pending.resolve();
    await original;
    expect(await run(source, {sourceType, modules, snapshot})).toMatchObject({ok: true, returnValue: sourceType === "module" ? {result: 7} : 7});
    expect(reads).toBe(1);
  } finally {pending.resolve(); await original;}
});

it("retains cyclic export graphs and callable properties while skipping saved data", async () => {
  let reads = 0;
  const pending = Promise.withResolvers<void>();
  const graph: {self?: unknown; call: () => number} = {call: () => 9};
  graph.self = graph;
  const modules = {host: {get value() {reads++; return 7;}, graph}};
  const bindings = {wait: declareHostOperation(() => pending.promise, "re-issue")};
  const source = 'import {value,graph} from "host";await wait();return [value,graph.self===graph,graph.call()]';
  const original = run(source, {modules, bindings});
  try {
    const snapshot = JSON.parse(await dump(original));
    pending.resolve();
    await original;
    expect(await run(source, {modules, bindings, snapshot})).toMatchObject({ok: true, returnValue: [7, true, 9]});
    expect(reads).toBe(1);
  } finally {pending.resolve(); await original;}
});

it("reconnects aliased Promise exports without rereading saved data", async () => {
  let reads = 0;
  const pending = Promise.withResolvers<void>();
  const promise = Promise.resolve(11);
  const modules = {host: {get value() {reads++; return 7;}, promise, alias: promise}};
  const bindings = {wait: declareHostOperation(() => pending.promise, "re-issue")};
  const source = 'import * as ns from "host";await wait();return [ns.value,ns.promise===ns.alias,await ns.promise]';
  const original = run(source, {modules, bindings});
  try {
    const snapshot = JSON.parse(await dump(original));
    pending.resolve();
    await original;
    expect(await run(source, {modules, bindings, snapshot,
      hostCallResumeProvider: ({callId, sourceHash, moduleId, operation, argumentDigest}) => ({
        callId, sourceHash, moduleId, operation, argumentDigest, outcome: {status: "fulfilled", value: 11}
      })
    })).toMatchObject({ok: true, returnValue: [7, true, 11]});
    expect(reads).toBe(1);
  } finally {pending.resolve(); await original;}
});

it("keeps exports available for modules first imported after restoration", async () => {
  const pending = Promise.withResolvers<void>();
  const modules = {later: new Map([["value", 7]])};
  const bindings = {wait: declareHostOperation(() => pending.promise, "re-issue")};
  const source = 'await wait();return (await import("later")).value';
  const original = run(source, {modules, bindings});
  try {
    const snapshot = JSON.parse(await dump(original));
    pending.resolve();
    expect(await original).toMatchObject({ok: true, returnValue: 7});
    expect(await run(source, {modules, bindings, snapshot})).toMatchObject({ok: true, returnValue: 7});
  } finally {pending.resolve(); await original;}
});

it("reads required export getters in caller order with descriptor checks between reads", async () => {
  const reads: string[] = [];
  const pending = Promise.withResolvers<void>();
  const host = {
    get z() {reads.push("z"); Object.defineProperty(host, "a", {enumerable: true}); return () => 7;},
    get a() {reads.push("a"); return () => 9;}
  };
  Object.defineProperty(host, "a", {enumerable: false});
  const modules = {host};
  const bindings = {wait: declareHostOperation(() => pending.promise, "re-issue")};
  const source = 'import {z,a} from "host";await wait();return [z(),a()]';
  const original = run(source, {modules, bindings});
  try {
    const snapshot = JSON.parse(await dump(original));
    pending.resolve();
    await original;
    reads.length = 0;
    Object.defineProperty(host, "a", {enumerable: false});
    expect(await run(source, {modules, bindings, snapshot})).toMatchObject({ok: true, returnValue: [7, 9]});
    expect(reads).toEqual(["z", "a"]);
  } finally {pending.resolve(); await original;}
});

it("reuses a saved data-only module without reading its registry getter", async () => {
  let reads = 0;
  const pending = Promise.withResolvers<void>();
  const modules = {get host() {reads++; return {value: 7};}};
  const bindings = {wait: declareHostOperation(() => pending.promise, "re-issue")};
  const source = 'import {value} from "host"; await wait(); return value';
  const original = run(source, {modules, bindings});
  try {
    const snapshot = JSON.parse(await dump(original));
    expect(reads).toBe(1);
    pending.resolve();
    await original;
    expect(await run(source, {modules, bindings, snapshot})).toMatchObject({ok: true, returnValue: 7});
    expect(reads).toBe(1);
  } finally {pending.resolve(); await original;}
});

it("preserves callable export aliases while skipping saved data in Map registries", async () => {
  let reads = 0;
  const pending = Promise.withResolvers<void>();
  const fn = () => 9;
  const modules = new Map([["host", {
    get value() {reads++; return 7;},
    a: fn, b: fn,
    wait: declareHostOperation(() => pending.promise, "re-issue")
  }]]);
  const source = 'import * as ns from "host"; await ns.wait(); return [ns.value,ns.a===ns.b,ns.a()]';
  const original = run(source, {modules});
  try {
    const snapshot = JSON.parse(await dump(original));
    expect(reads).toBe(1);
    pending.resolve();
    await original;
    for (let cycle = 0; cycle < 2; cycle++)
      expect(await run(source, {modules, snapshot})).toMatchObject({ok: true, returnValue: [7, true, 9]});
    expect(reads).toBe(1);
  } finally {pending.resolve(); await original;}
});
