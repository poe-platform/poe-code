import {expect, it} from "vitest";
import {run} from "../run.js";
import {dump} from "../dump.js";
import {createRealm} from "../realm.js";
import {declareHostOperation} from "./host-bridge.js";

it.each(["plain", "extension", "module"])(
  "reconciles shared writes made after a %s checkpoint without repeating the operation", async mode => {
    let entered!: () => void;
    let release!: () => void;
    const ready = new Promise<void>(resolve => {entered = resolve;});
    const gate = new Promise<void>(resolve => {release = resolve;});
    const source = `let calls=0;const b=new SharedArrayBuffer(4);const view=new Uint8Array(b);
      const input={id:"write-7",buffer:b,view};
      const pending=mutate(input,input);input.id="changed";calls++;
      const value=await pending;
      ${mode === "module" ? "export const result=" : "return "}[calls,value,view[0],input.id]`;
    const options = mode === "extension" ? {extensions: []} : mode === "module" ? {sourceType: "module" as const} : {};
    let invocations = 0;
    const execution = run(source, {...options, bindings: {
      mutate: declareHostOperation(async (input: {buffer: SharedArrayBuffer}) => {
        invocations++;
        entered();
        await gate;
        new Uint8Array(input.buffer)[0] = 7;
        return 17;
      }, "read-side-effect")
    }});
    let snapshot;
    try {
      await Promise.race([ready, execution.then(result => {throw result;})]);
      snapshot = JSON.parse(await dump(execution));
    } finally {release(); await execution;}
    const expected = {ok: true, returnValue: mode === "module" ? {result: [1, 17, 7, "changed"]} : [1, 17, 7, "changed"]};
    expect(await execution).toMatchObject(expected);
    expect(await run(source, {...options, snapshot, bindings: {
      mutate: declareHostOperation(() => {invocations++; throw new Error("Must not repeat the operation");}, "read-side-effect")
    }, hostCallResumeProvider: (request, context) => {
      const input = context!.arguments[0] as {id: string; buffer: SharedArrayBuffer; view: Uint8Array};
      expect(input.id).toBe("write-7");
      expect(input).toBe(context!.arguments[1]);
      expect(input.view.buffer).toBe(input.buffer);
      expect(input.view[0]).toBe(0);
      input.view[0] = 7;
      input.id = "provider changed";
      return {...request, outcome: {status: "fulfilled", value: 17}};
    }})).toMatchObject(expected);
    expect(invocations).toBe(1);
  }
);

it("retains reconciled shared growth and writes through a second paused realm checkpoint", async () => {
  let entered!: () => void;
  let ready = new Promise<void>(resolve => {entered = resolve;});
  let calls = 0;
  const mutate = declareHostOperation(() => {calls++; entered(); return new Promise(() => {});}, "read-side-effect");
  let realm = createRealm({bindings: {mutate}});
  let execution = realm.evaluate(`const b=new SharedArrayBuffer(4,{maxByteLength:16});
    const view=new Uint8Array(b);let caught;try {await mutate(b,view);} catch(e) {caught=e;}`).catch(error => error);
  try {
    await Promise.race([ready, execution.then(result => {throw result;})]);
    await realm.pause();
    let snapshot = JSON.parse(await dump(realm));
    await realm.close(); await execution;
    ready = new Promise<void>(resolve => {entered = resolve;});
    realm = createRealm({snapshot, bindings: {mutate}, hostCallResumeProvider: (_request, context) => {
      const buffer = context!.arguments[0] as SharedArrayBuffer;
      const view = context!.arguments[1] as Uint8Array;
      expect(view.buffer).toBe(buffer);
      expect(view.length).toBe(4);
      buffer.grow(8);
      view[7] = 9;
      entered();
      return new Promise(() => {});
    }});
    execution = realm.evaluate("return 0;").catch(error => error);
    await Promise.race([ready, execution.then(result => {throw result;})]);
    await realm.pause();
    snapshot = JSON.parse(await dump(realm));
    await realm.close(); await execution;
    realm = createRealm({snapshot, bindings: {mutate}, hostCallResumeProvider: (request, context) => {
      const buffer = context!.arguments[0] as SharedArrayBuffer;
      const view = context!.arguments[1] as Uint8Array;
      expect(buffer.byteLength).toBe(8);
      expect(view.length).toBe(8);
      expect(view[7]).toBe(9);
      view[0] = 7;
      return {...request, outcome: {status: "rejected", reason: "completed elsewhere"}};
    }});
    expect(await realm.evaluate('return [b.byteLength,view.length,view[0],view[7],caught]'))
      .toMatchObject({ok: true, returnValue: [8, 8, 7, 9, "completed elsewhere"]});
    expect(calls).toBe(1);
  } finally {await realm.close(); await execution;}
});
