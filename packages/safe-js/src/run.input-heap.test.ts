import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each(["binding", "module", "argument"].flatMap(kind => [false, true].map(extensions => ({kind, extensions}))))(
  "keeps a guest Error and native Promise in the execution heap ($kind, extensions=$extensions)", async ({kind, extensions}) => {
  const created = await run('return new TypeError("saved")');
  expect(created.ok).toBe(true);
  const input = {error: created.returnValue, promise: Promise.resolve(7)};
  const waiting = Promise.withResolvers<void>();
  const wait = declareHostOperation(() => waiting.promise, "re-issue");
  const source = kind === "argument" ? 'await wait(); export default async input => [input.error.name,input.error.message,await input.promise]'
    : `${kind === "module" ? 'import {input} from "host";' : ''} await wait(); return [input.error.name,input.error.message,await input.promise]`;
  const task = run(source, {...(extensions ? {extensions: []} : {}), bindings: {wait, ...(kind === "binding" ? {input} : {})},
    ...(kind === "module" ? {modules: {host: {input}}} : {}), ...(kind === "argument" ? {entryPointArgs: [input]} : {})});
  try {
    const snapshot = JSON.parse(await dump(task));
    expect(snapshot.initialInputs).toBeUndefined();
    waiting.resolve();
    expect(await task).toMatchObject({ok: true, returnValue: ["TypeError", "saved", 7]});
    expect(await run(source, {...(extensions ? {extensions: []} : {}), snapshot, bindings: {wait},
      hostCallResumeProvider: request => ({...request, outcome: {status: "fulfilled", value: 7}})}))
      .toMatchObject({ok: true, returnValue: ["TypeError", "saved", 7]});
  } finally {waiting.resolve(); await task.catch(() => undefined);}
});


it("keeps distinct Promise properties of a guest Error across a checkpoint", async () => {
  const created = await run('return new Error("saved")');
  if (created.returnValue === null || typeof created.returnValue !== "object") throw new Error("Missing Error");
  const input = Object.assign(created.returnValue, {a: Promise.resolve(1), b: Promise.resolve(2)});
  const source = "await 0; return [input.a===input.b,await input.a,await input.b]";
  const task = run(source, {bindings: {input}});
  expect(await task).toMatchObject({ok: true, returnValue: [false, 1, 2]});
  expect(await run(source, {snapshot: JSON.parse(await dump(task))}))
    .toMatchObject({ok: true, returnValue: [false, 1, 2]});
});

it("retains metadata and aliases of an externally supplied sandbox Promise", async () => {
  const {createSandboxPromise, getPromiseProperties} = await import("./interp/values.js");
  const input = createSandboxPromise(Promise.resolve(7));
  getPromiseProperties(input).tag = "saved";
  const source = 'return [input===alias,input.tag,await input]';
  const task = run(source, {bindings: {input, alias: input}});
  expect(await task).toMatchObject({ok: true, returnValue: [true, "saved", 7]});
  expect(await run(source, {snapshot: JSON.parse(await dump(task))}))
    .toMatchObject({ok: true, returnValue: [true, "saved", 7]});
});

it("checkpoints a native Promise first imported after execution is restored", async () => {
  const gate = Promise.withResolvers<void>();
  const wait = declareHostOperation(() => gate.promise, "re-issue");
  let reached = () => {};
  const mark = () => reached();
  const source = 'await wait(); const {input}=await import("later"); mark(); return await input';
  const original = run(source, {bindings: {wait, mark}, modules: {later: {input: Promise.resolve(9)}}});
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));}
  finally {gate.resolve(); await original;}
  const pending = Promise.withResolvers<number>();
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const resumed = run(source, {snapshot, bindings: {wait, mark}, modules: {later: {input: pending.promise}}});
  try {
    await ready;
    const saved = JSON.parse(await dump(resumed));
    pending.resolve(9);
    expect(await resumed).toMatchObject({ok: true, returnValue: 9});
    expect(await run(source, {snapshot: saved, bindings: {wait, mark},
      hostCallResumeProvider: request => ({...request, outcome: {status: "fulfilled", value: 9}})}))
      .toMatchObject({ok: true, returnValue: 9});
  } finally {pending.resolve(9); await resumed.catch(() => undefined);}
});

it.each(["argument", "import-meta"])("retains data-only native function admission for %s", async kind => {
  let calls = 0;
  const input = {then(resolve: (value: number) => void) {calls++; resolve(7);}};
  const task = run("export default () => 1", kind === "argument" ? {entryPointArgs: [input]} : {importMeta: {input}});
  await expect(task).rejects.toThrow(/function/);
  expect(calls).toBe(0);
});

it.each(["date", "buffer", "view", "typed-array", "temporal"].flatMap(kind => [false, true].map(extensions => ({kind, extensions}))))(
  "retains symbol metadata on $kind entry data (extensions=$extensions)", async ({kind, extensions}) => {
  const {Temporal} = await import("temporal-polyfill/full/implementation");
  const input = kind === "date" ? new Date(0) : kind === "buffer" ? new ArrayBuffer(4)
    : kind === "view" ? new DataView(new ArrayBuffer(4)) : kind === "typed-array" ? new Uint8Array(4) : new Temporal.PlainDate(2026, 12, 30);
  Object.defineProperty(input, Symbol("metadata"), {value: Promise.resolve(7)});
  const source = 'export default async x=>{const key=Object.getOwnPropertySymbols(x).find(s=>s.description==="metadata");return [await x[key],Object.getOwnPropertyDescriptor(x,key).writable]}';
  const options = {...(extensions ? {extensions: []} : {}), entryPointArgs: [input]};
  const task = run(source, options);
  expect(await task).toMatchObject({ok: true, returnValue: [7, false]});
  expect(await run(source, {...options, snapshot: JSON.parse(await dump(task))})).toMatchObject({ok: true, returnValue: [7, false]});
});

it.each(["date", "buffer", "view", "typed-array", "boxed", "temporal"].flatMap(kind => [false, true].map(extensions => ({kind, extensions}))))(
  "reconnects a $kind metadata Promise to a late module import (extensions=$extensions)", async ({kind, extensions}) => {
  const {Temporal} = await import("temporal-polyfill/full/implementation");
  const input = kind === "date" ? new Date(0) : kind === "buffer" ? new ArrayBuffer(4)
    : kind === "view" ? new DataView(new ArrayBuffer(4)) : kind === "typed-array" ? new Uint8Array(4)
      : kind === "boxed" ? Object("text") : new Temporal.PlainDate(2026, 12, 30);
  const pending = Promise.withResolvers<number>();
  const ready = Promise.withResolvers<void>();
  const mark = () => ready.resolve();
  Object.defineProperty(input, Symbol("metadata"), {value: pending.promise});
  const source = 'export default async x=>{const key=Object.getOwnPropertySymbols(x).find(s=>s.description==="metadata");const p=x[key];p.tag="saved";mark();await p;const {other}=await import("later");return [p===other,other.tag]}';
  const options = {...(extensions ? {extensions: []} : {}), entryPointArgs: [input], bindings: {mark}, modules: {later: {other: pending.promise}}};
  const task = run(source, options);
  let snapshot;
  try {await ready.promise; snapshot = JSON.parse(await dump(task));}
  finally {pending.resolve(7); await task;}
  expect(await run(source, {...options, snapshot,
    hostCallResumeProvider: request => ({...request, outcome: {status: "fulfilled", value: 7}})}))
    .toMatchObject({ok: true, returnValue: [true, "saved"]});
});
