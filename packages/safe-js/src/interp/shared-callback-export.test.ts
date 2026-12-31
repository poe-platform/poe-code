import { expect, it } from "vitest";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { run } from "../run.js";
import { dump } from "../dump.js";
import { declareHostOperation } from "./host-bridge.js";

it("recovers storage exported only by a guest callback", async () => {
  let calls = 0;
  const source = `const b=new SharedArrayBuffer(4);const a=new Uint8Array(b);
    await receive(()=>b);return a[0]`;
  const bindings = {
    receive: async (callback: () => Promise<SharedArrayBuffer>) => {
      calls++;
      const buffer = await callback();
      new Uint8Array(buffer)[0] = 7;
    }
  };
  const original = await run(source, { bindings });
  expect(original).toMatchObject({ ok: true, returnValue: 7 });
  expect(original.snapshot.replayError).toBeUndefined();
  expect(await run(source, { bindings, snapshot: JSON.parse(await dump(original)) }))
    .toMatchObject({ ok: true, returnValue: 7 });
  expect(calls).toBe(1);
});

it.each(["b", "new Uint8Array(b)", "new DataView(b)", "{nested:[b,b]}"])(
  "restores shared callback exports nested in %s", async expression => {
    const source = `const b=new SharedArrayBuffer(8);
      await receive(async()=>${expression.startsWith("{") ? `(${expression})` : expression});return 17`;
    const bindings = { receive: async (callback: () => Promise<unknown>) => { await callback(); } };
    const result = await run(source, {bindings});
    expect(result).toMatchObject({ ok: true, returnValue: 17 });
    expect(await run(source, {bindings, snapshot: JSON.parse(await dump(result))}))
      .toMatchObject({ok: true, returnValue: 17});
  }
);

it.each([false, true])("restores thrown shared callback storage (async=%s)", async asynchronous => {
  const source = `const b=new SharedArrayBuffer(4);
    await receive(${asynchronous ? "async " : ""}()=>{throw {buffer:b}});return 17`;
  const bindings = { receive: async (callback: () => Promise<unknown>) => {
      await expect(callback()).rejects.toHaveProperty("buffer");
    } };
  const result = await run(source, {bindings});
  expect(result).toMatchObject({ ok: true, returnValue: 17 });
  expect(await run(source, {bindings, snapshot: JSON.parse(await dump(result))}))
    .toMatchObject({ok: true, returnValue: 17});
});

it("reconciles callback-only storage after the host acknowledges receiving it", async () => {
  let entered!: () => void;
  let release!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const source = `const b=new SharedArrayBuffer(4);let calls=0;await receive(()=>{calls++;return b});return [calls,new Uint8Array(b)[0]]`;
  const pending = run(source, { bindings: {
    receive: declareHostOperation(async (callback: () => Promise<SharedArrayBuffer>) => {
      const buffer = await callback();
      entered();
      await gate;
      new Uint8Array(buffer)[0] = 7;
    }, "read-side-effect")
  } });
  try {
    await ready;
    const snapshot = JSON.parse(await dump(pending, {mode: "replay"}));
    expect(await run(source, {snapshot, bindings: {
      receive: declareHostOperation(() => {throw new Error("Must not repeat operation");}, "read-side-effect")
    }, hostCallResumeProvider: async (request, context) => {
      const buffer = await context!.replayed[0].result as SharedArrayBuffer;
      expect(new Uint8Array(buffer)[0]).toBe(0);
      new Uint8Array(buffer)[0] = 7;
      return {...request, callbackDisposition: "joined", outcome: {status: "fulfilled", value: undefined}};
    }})).toMatchObject({ok: true, returnValue: [1, 7]});
  } finally {
    release();
    expect(await pending).toMatchObject({ ok: true, returnValue: [1, 7] });
  }
});

it("keeps confined shared memory recoverable when callbacks export ordinary data", async () => {
  let calls = 0;
  const source = `const b=new SharedArrayBuffer(4);const a=new Int32Array(b);
    Atomics.store(a,0,7);await receive(()=>new Uint8Array([1,2]));return Atomics.load(a,0)`;
  const bindings = { receive: async (callback: () => Promise<unknown>) => { calls++; await callback(); } };
  const original = await run(source, { bindings });
  expect(original).toMatchObject({ ok: true, returnValue: 7 });
  expect(original.snapshot.replayError).toBeUndefined();
  expect(await run(source, { bindings, snapshot: JSON.parse(await dump(original)) }))
    .toMatchObject({ ok: true, returnValue: 7 });
  expect(calls).toBe(1);
});

it.each(["plain", "extension", "module"])("preserves new callback storage through repeated %s checkpoints", async mode => {
  const source = `const b=new SharedArrayBuffer(4);let calls=0;
    await receive(()=>{calls++;return {buffer:b,view:new Uint8Array(b)}});
    ${mode === "module" ? "export const result=" : "return "}[calls,new Uint8Array(b)[0],"hostOnly" in b]`;
  const options = mode === "extension" ? {extensions: []} : mode === "module" ? {sourceType: "module" as const} : {};
  let snapshot;
  for (let cycle = 0; cycle < 3; cycle++) {
    let entered!: () => void;
    let release!: () => void;
    const ready = new Promise<void>(resolve => {entered = resolve;});
    const gate = new Promise<void>(resolve => {release = resolve;});
    const execution = run(source, {...options, snapshot, bindings: {
      receive: declareHostOperation(async (callback: () => Promise<{buffer: SharedArrayBuffer; view: Uint8Array}>) => {
        const {buffer, view} = await callback();
        expect(view.buffer).toBe(buffer);
        expect(view[0]).toBe(cycle);
        view[0]++;
        Object.defineProperty(buffer, "hostOnly", {get() {throw new Error("Host getter must not enter the checkpoint");}});
        entered();
        await gate;
      }, "re-issue")
    }});
    try {
      await Promise.race([ready, execution.then(result => {throw result;})]);
      snapshot = JSON.parse(await dump(execution));
    } finally {release(); await execution;}
    expect(await execution).toMatchObject({ok: true,
      returnValue: mode === "module" ? {result: [1, cycle + 1, false]} : [1, cycle + 1, false]});
  }
});

it("recovers callback-export storage after an independently scheduled worker write", async () => {
  const worker = new Worker(`
    const {parentPort}=require('node:worker_threads');
    parentPort.once('message',buffer=>{
      const view=new Int32Array(buffer);
      Atomics.store(view,1,1);
      parentPort.postMessage('ready');
      Atomics.wait(view,1,1);
      Atomics.store(view,0,7);
      parentPort.postMessage('written');
    });`, { eval: true, execArgv: [] });
  let hostProgressed = false;
  let calls = 0;
  const source = `const b=new SharedArrayBuffer(8);await receive(()=>b);
    return Atomics.load(new Int32Array(b),0)`;
  const bindings = { receive: async (callback: () => Promise<SharedArrayBuffer>) => {
    calls++;
    const buffer = await callback();
    const ready = once(worker, "message");
    worker.postMessage(buffer);
    expect((await ready)[0]).toBe("ready");
    await new Promise<void>(resolve => setImmediate(resolve));
    hostProgressed = true;
    const written = once(worker, "message");
    const view = new Int32Array(buffer);
    Atomics.store(view, 1, 2);
    Atomics.notify(view, 1);
    expect((await written)[0]).toBe("written");
  } };
  try {
    const original = await run(source, { bindings });
    expect(original).toMatchObject({ ok: true, returnValue: 7 });
    expect(hostProgressed).toBe(true);
    expect(await run(source, { bindings, snapshot: JSON.parse(await dump(original)) }))
      .toMatchObject({ok: true, returnValue: 7});
    expect(calls).toBe(1);
  } finally {
    await worker.terminate();
  }
});
