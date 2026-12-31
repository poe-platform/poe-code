import {expect, it} from "vitest";
import {run} from "../run.js";
import {dump} from "../dump.js";
import {createRealm} from "../realm.js";
import {declareHostOperation} from "./host-bridge.js";

it.each(["b", "new Uint8Array(b)", "new DataView(b)", "({nested:[b,b]})"])(
  "checkpoints a callback returning already tracked shared storage through %s", async expression => {
    let calls = 0;
    const source = `const b=new SharedArrayBuffer(4);await receive(b,()=>${expression});return new Uint8Array(b)[0]`;
    const bindings = {
      receive: async (buffer: SharedArrayBuffer, callback: () => Promise<unknown>) => {
        calls++;
        await callback();
        new Uint8Array(buffer)[0] = 7;
      }
    };
    const result = await run(source, {bindings});
    expect(result).toMatchObject({ok: true, returnValue: 7});
    expect(await run(source, {bindings, snapshot: JSON.parse(await dump(result))}))
      .toMatchObject({ok: true, returnValue: 7});
    expect(calls).toBe(1);
  }
);

it.each(["plain", "extension", "module"].flatMap(mode => [false, true].map(previousCall => ({mode, previousCall}))))(
  "retains shared callback aliases through repeated restores (mode=$mode, previousCall=$previousCall)", async ({mode, previousCall}) => {
  const source = `const b=new SharedArrayBuffer(4);let calls=0;
    ${previousCall ? "save(b);" : ""}await receive(${previousCall ? "undefined" : "b"},()=>{calls++;return {buffer:b}});
    ${mode === "module" ? "export const result=" : "return "}[calls,new Uint8Array(b)[0]]`;
  let saves = 0;
  let snapshot;
  for (let cycle = 0; cycle < 3; cycle++) {
    let entered!: () => void;
    let release!: () => void;
    const ready = new Promise<void>(resolve => {entered = resolve;});
    const gate = new Promise<void>(resolve => {release = resolve;});
    const execution = run(source, {...(mode === "extension" ? {extensions: []} : mode === "module" ? {sourceType: "module" as const} : {}), snapshot, bindings: {
      save: () => {saves++;},
      receive: declareHostOperation(async (buffer: SharedArrayBuffer | undefined, callback: () => Promise<{buffer: SharedArrayBuffer}>) => {
        const alias = (await callback()).buffer;
        expect(new Uint8Array(buffer ?? alias)[0]).toBe(cycle);
        new Uint8Array(alias)[0]++;
        expect(new Uint8Array(buffer ?? alias)[0]).toBe(cycle + 1);
        entered();
        await gate;
      }, "re-issue")
    }});
    try {
      await Promise.race([ready, execution.then(result => {throw result;})]);
      snapshot = JSON.parse(await dump(execution));
    } finally {release(); await execution;}
    expect(await execution).toMatchObject({ok: true, returnValue: mode === "module" ? {result: [1, cycle + 1]} : [1, cycle + 1]});
  }
  expect(saves).toBe(previousCall ? 1 : 0);
});

it("retains thrown shared callback aliases in a paused realm", async () => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = createRealm({bindings: {
    receive: declareHostOperation(async (buffer: SharedArrayBuffer, callback: () => Promise<never>) => {
      await callback().catch((alias: SharedArrayBuffer) => {new Uint8Array(alias)[0] = 7;});
      expect(new Uint8Array(buffer)[0]).toBe(7);
      entered();
      return new Promise(() => {});
    }, "re-issue")
  }});
  const execution = original.evaluate('const b=new SharedArrayBuffer(4);let calls=0;await receive(b,()=>{calls++;throw b});').catch(error => error);
  let snapshot;
  try {
    await Promise.race([ready, execution.then(result => {throw result;})]);
    await original.pause();
    snapshot = JSON.parse(await dump(original));
  } finally {await original.close(); await execution;}
  const restored = createRealm({snapshot, bindings: {
    receive: declareHostOperation(async (buffer: SharedArrayBuffer, callback: () => Promise<never>) => {
      await callback().catch((alias: SharedArrayBuffer) => {new Uint8Array(alias)[0] = 9;});
      expect(new Uint8Array(buffer)[0]).toBe(9);
    }, "re-issue")
  }});
  try {expect(await restored.evaluate('return [calls,new Uint8Array(b)[0]]')).toMatchObject({ok: true, returnValue: [1, 9]});}
  finally {await restored.close();}
});

it("checkpoints tracked backing storage without importing host wrapper properties", async () => {
  const source = 'const b=new SharedArrayBuffer(4);await receive(b,()=>b);return [new Uint8Array(b)[0],"hostOnly" in b]';
  let calls = 0;
  const bindings = {receive: async (buffer: SharedArrayBuffer, callback: () => Promise<SharedArrayBuffer>) => {
    calls++;
    Object.defineProperty(buffer, "hostOnly", {get() {throw new Error("Host wrapper getter must not run");}});
    new Uint8Array(await callback())[0] = 7;
  }};
  const original = await run(source, {bindings});
  expect(original).toMatchObject({ok: true, returnValue: [7, false]});
  expect(await run(source, {bindings, snapshot: JSON.parse(await dump(original))}))
    .toMatchObject({ok: true, returnValue: [7, false]});
  expect(calls).toBe(1);
});
