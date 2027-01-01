import {setImmediate} from "node:timers/promises";
import {expect, it, vi} from "vitest";
import {createRealm, declareHostOperation, defineExtension, dump, type RunSnapshot} from "./index.js";

vi.mock("#safe-js-platform", async () => {
  const native = await vi.importActual<typeof import("./platform/node.js")>("#safe-js-platform");
  const {StackContext} = await import("./platform/context.js");
  return {...native, AsyncLocalStorage: StackContext};
});

it.each([undefined, "after-prefix"] as const)("restores a waiting portable callback without repeating its prefix (%s)", async callbackScheduling => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    let callback: unknown;
    const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(), done = Promise.withResolvers<void>();
    const prefix = vi.fn();
    const extension = defineExtension({manifest: {version: 1, name: "registered", globals: ["register"], capabilities: ["guest:retain"]}, setup(context) {
      return {globals: {register: context.retainCallbackArguments(declareHostOperation(value => {callback = value;}, "read-side-effect", {
        onReplay: args => {callback = args[0];}
      }))}};
    }});
    const realm = createRealm({snapshot, callbackScheduling, extensions: [extension], grants: ["guest:retain"], bindings: {
      prefix, wait: declareHostOperation(() => {entered.resolve(); return finish.promise;}, "re-issue"), done: () => done.resolve()
    }});
    let invocation: Promise<unknown> | undefined;
    let pausing: Promise<void> | undefined;
    try {
      expect(await realm.evaluate(cycle === 0
        ? "var count = 0; register(async () => {prefix(); count++; await wait(); count++; done(); return count;}); return count;"
        : "return count;")).toMatchObject({ok: true, returnValue: cycle === 0 ? 0 : 1});
      if (cycle === 0) {
        const started = realm.startCallback(callback); invocation = started.result;
        await started.synchronous;
      }
      await entered.promise;
      pausing = realm.pause();
      await setImmediate();
      expect(realm.executionState).toBe("paused");
      await pausing; snapshot = JSON.parse(await dump(realm));
      realm.resume(); finish.resolve(); await done.promise;
      if (invocation !== undefined) expect(await invocation).toBe(2);
      expect(await realm.evaluate("return count;")).toMatchObject({ok: true, returnValue: 2});
      expect(prefix).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
    } finally {
      finish.resolve(); await pausing;
      realm.resume(); await invocation?.catch(() => undefined); await realm.close();
    }
  }
});

it.each([undefined, "after-prefix"] as const)("releases a waiting portable callback job (%s)", async callbackScheduling => {
  const callbacks: unknown[] = [];
  const effects: string[] = [];
  const finish = Promise.withResolvers<void>();
  const realm = createRealm({callbackScheduling, bindings: {
    save: (callback: unknown) => {callbacks.push(callback);},
    mark: (value: string) => {effects.push(value);}, wait: () => finish.promise
  }});
  const pending: Promise<unknown>[] = [];
  try {
    expect(await realm.evaluate('save(async () => {mark("before"); await wait(); mark("after");}); save(() => mark("second"));'))
      .toMatchObject({ok: true});
    const first = realm.startCallback(callbacks[0]); pending.push(first.result);
    await first.synchronous;
    expect(effects).toEqual(["before"]);
    const second = realm.startCallback(callbacks[1]); pending.push(second.result);
    await setImmediate();
    expect([...effects]).toEqual(["before", "second"]);
    finish.resolve();
    await Promise.all(pending);
    expect(effects).toEqual(["before", "second", "after"]);
  } finally {
    finish.resolve(); await Promise.allSettled(pending); await realm.close();
  }
});
