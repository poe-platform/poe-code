import {expect, it, vi} from "vitest";
import {run, dump, declareHostOperation, admitNativePromiseProperties} from "./index.js";
import type {SafeJSSnapshot} from "./restore.js";
import type {HostCallResumeRequest} from "./interp/host-call.js";

it.each(["fulfilled", "rejected"] as const)("restores aliased pending entry promises with a %s outcome", async status => {
  const log = vi.fn();
  const source = `console.log("top"); export default async (a,b) => {
    console.log("entry"); boundary();
    const read=p=>p.then(x=>x,e=>e);
    const first=await read(a.promise), second=await read(b.promise);
    return [a===b,a.promise===b.promise,first===second,first.message];
  };`;
  let release!: (value: unknown) => void;
  const promise = new Promise(resolve => {release = resolve;});
  const arg = {promise};
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const boundary = declareHostOperation(() => {reached();}, "re-issue");
  const original = run(source, {extensions: [], entryPointArgs: [arg, arg], bindings: {boundary}, sink: {log, error: vi.fn()}});
  void original.catch(() => {reached();});
  let snapshot: SafeJSSnapshot;
  try {
    await ready;
    await new Promise<void>(resolve => setImmediate(resolve));
    snapshot = JSON.parse(await dump(original));
  } finally {
    release({message: "original"});
    expect(await original).toMatchObject({ok: true, returnValue: [true, true, true, "original"]});
  }
  const provider = vi.fn((request: HostCallResumeRequest) => ({
    callId: request.callId, sourceHash: request.sourceHash, moduleId: request.moduleId,
    operation: request.operation, argumentDigest: request.argumentDigest,
    outcome: status === "fulfilled" ? {status, value: {message: "restored"}} : {status, reason: {message: "restored"}}
  }));
  const restored = run(source, {extensions: [], snapshot, bindings: {boundary}, hostCallResumeProvider: provider, sink: {log, error: vi.fn()}});
  expect(await restored).toMatchObject({ok: true, returnValue: [true, true, true, "restored"]});
  expect(provider).toHaveBeenCalledOnce();
  const completed = JSON.parse(await dump(restored));
  expect(await run(source, {extensions: [], snapshot: completed, bindings: {boundary}, sink: {log, error: vi.fn()}}))
    .toMatchObject({ok: true, returnValue: [true, true, true, "restored"]});
  expect(log.mock.calls).toEqual([["top"], ["entry"]]);
});

it("retains pending entry input recovery across a top-level checkpoint", async () => {
  const log = vi.fn();
  const source = 'console.log("top"); await wait(); export default async p=>{console.log("entry");return await p;};';
  let release!: (value: number) => void;
  const input = new Promise<number>(resolve => {release = resolve;});
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => {finish = resolve;});
  const original = run(source, {extensions: [], entryPointArgs: [input], sink: {log, error: vi.fn()},
    bindings: {wait: declareHostOperation(() => {entered();return waiting;}, "re-issue")}});
  void original.catch(() => {entered();});
  let snapshot: SafeJSSnapshot;
  try {await ready; snapshot = JSON.parse(await dump(original));}
  finally {finish(); release(7); expect(await original).toMatchObject({ok: true, returnValue: 7});}
  log.mockClear();
  const provider = vi.fn((request: HostCallResumeRequest) => ({
    callId: request.callId, sourceHash: request.sourceHash, moduleId: request.moduleId,
    operation: request.operation, argumentDigest: request.argumentDigest,
    outcome: {status: "fulfilled" as const, value: 11}
  }));
  expect(await run(source, {extensions: [], snapshot, sink: {log, error: vi.fn()}, hostCallResumeProvider: provider,
    bindings: {wait: declareHostOperation(() => Promise.resolve(), "re-issue")}}))
    .toMatchObject({ok: true, returnValue: 11});
  expect(provider).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledExactlyOnceWith("entry");
});

it("recaptures pending input reconciliation without repeating entry work", async () => {
  const log = vi.fn();
  const source = 'export default async p=>{console.log("entry");boundary();return await p;};';
  let entered!: () => void;
  let ready = new Promise<void>(resolve => {entered = resolve;});
  const boundary = declareHostOperation(() => {entered();}, "re-issue");
  let snapshot: SafeJSSnapshot | undefined;
  for (let cycle = 0; cycle < 2; cycle++) {
    if (cycle > 0) ready = new Promise<void>(resolve => {entered = resolve;});
    const controller = new AbortController();
    const execution = run(source, {extensions: [], snapshot, signal: controller.signal, bindings: {boundary}, sink: {log, error: vi.fn()},
      ...(cycle === 0 ? {entryPointArgs: [new Promise(() => {})]} : {
        hostCallResumeProvider: () => {entered(); return new Promise(() => {});}
      })
    });
    void execution.catch(() => {entered();});
    try {
      await ready;
      await new Promise<void>(resolve => setImmediate(resolve));
      snapshot = JSON.parse(await dump(execution));
    } finally {controller.abort(); await execution.catch(() => undefined);}
  }
  await expect(run(source, {extensions: [], snapshot, bindings: {boundary}}))
    .rejects.toMatchObject({action: "external-reconciliation"});
  const provider = vi.fn((request: HostCallResumeRequest) => ({
    callId: request.callId, sourceHash: request.sourceHash, moduleId: request.moduleId,
    operation: request.operation, argumentDigest: request.argumentDigest,
    outcome: {status: "fulfilled" as const, value: 9}
  }));
  expect(await run(source, {extensions: [], snapshot, bindings: {boundary}, hostCallResumeProvider: provider, sink: {log, error: vi.fn()}}))
    .toMatchObject({ok: true, returnValue: 9});
  expect(provider).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledExactlyOnceWith("entry");
});

it.each([false, true].flatMap(extensions => [false, true].map(rejected=>({extensions,rejected}))))("preserves input promise properties and settlement aliases ($extensions/$rejected)", async ({extensions,rejected}) => {
  let release!: (value: unknown) => void;
  let fail!: (reason: unknown) => void;
  const promise = new Promise((resolve, reject) => {release = resolve;fail = reject;});
  const metadata = {answer: 42};
  Object.defineProperty(promise, Symbol.for("metadata"), {value: metadata, enumerable: true});
  // Native Promise data properties need explicit admission at the input boundary.
  admitNativePromiseProperties(promise, [Symbol.for("metadata")]);
  const source = 'export default async (p,m,key)=>{const v=await p.then(x=>x,e=>e);return [p[key]===m,v.self===p,v.metadata===p[key],v.metadata.answer]};';
  const original = run(source, {...(extensions ? {extensions: []} : {}), entryPointArgs: [promise, metadata, Symbol.for("metadata")]});
  if (rejected) fail({self: promise, metadata}); else release({self: promise, metadata});
  expect(await original).toMatchObject({ok: true, returnValue: [true, true, false, 42]});
  const snapshot = JSON.parse(await dump(original));
  expect(await run(source, {...(extensions ? {extensions: []} : {}), snapshot})).toMatchObject({ok: true, returnValue: [true, true, false, 42]});
});
