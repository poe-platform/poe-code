import {expect, it, vi} from "vitest";
import {createRealm, declareHostOperation, defineExtension, dump, type RunSnapshot} from "./index.js";

it.each([false, true])("preserves callback release after completed operations (retained value: %s)", async retained => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const calls = vi.fn();
    let release: (() => void) | undefined;
    const extension = defineExtension({manifest: {version: 1, name: "completed", globals: ["hold"], capabilities: ["guest:retain"]},
      setup(context) {
        const operation = declareHostOperation(async (callback, value) => {
          calls(); expect(await callback()).toBe(1);
          release = () => {context.releaseCallback(callback); if (retained) context.releaseGuestReference(value);};
          return retained ? value : 7;
        }, "re-issue");
        return {globals: {hold: retained ? context.retainGuestArguments(operation, 1) : operation}};
      }});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["guest:retain"]});
    try {
      expect(await realm.evaluate(cycle === 0
        ? `var target = new (class {value = 7}); var answer = await hold(() => 1${retained ? ", target" : ""}); return ${retained ? "answer === target" : "answer === 7"};`
        : `return ${retained ? "answer === target" : "answer === 7"};`)).toMatchObject({ok: true, returnValue: true});
      expect(calls).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
      release?.();
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});

it.each([false, true])("keeps recovery-provider callbacks valid until the provider releases them (owned: %s)", async owned => {
  const source = `var count = 0; var answer = await hold(() => ++count); return [answer, count];`;
  const create = () => {
    const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<number>();
    let release!: (callback: unknown) => void;
    const extension = defineExtension({manifest: {version: 1, name: "provider", globals: ["hold"], capabilities: ["guest:retain"]},
      setup(context) {
        release = context.releaseCallback;
        const operation = declareHostOperation(() => {entered.resolve(); return finish.promise;}, "read-side-effect");
        return {globals: {hold: owned ? context.retainCallbackArguments(operation) : operation}};
      }});
    return {extension, entered: entered.promise, finish: () => finish.resolve(0), release: (callback: unknown) => release(callback)};
  };
  const original = create();
  const realm = createRealm({extensions: [original.extension], grants: ["guest:retain"]});
  const task = realm.evaluate(source);
  try {
    await Promise.race([original.entered, task]); await realm.pause();
    const snapshot = JSON.parse(await dump(realm));
    const next = create();
    const provider = vi.fn(async (request, context) => {
      await Promise.resolve();
      const callback = context.callbacks.get(1)!;
      const value = await callback();
      next.release(callback);
      return {...request, callbackDisposition: "joined" as const, outcome: {status: "fulfilled" as const, value: context.toSandboxValue(value)}};
    });
    const restored = createRealm({snapshot, extensions: [next.extension], grants: ["guest:retain"], hostCallResumeProvider: provider});
    try {
      expect(await restored.evaluate("return [answer, count];")).toMatchObject({ok: true, returnValue: [1, 1]});
      expect(provider).toHaveBeenCalledOnce();
      expect(JSON.parse(await dump(restored)).rootScope).toBeDefined();
    } finally {await restored.close();}
  } finally {realm.resume(); original.finish(); expect(await task).toMatchObject({ok: true, returnValue: [0, 0]}); await realm.close();}
});

it("preserves an ordinary callback exposed before a fresh host operation throws", async () => {
  let callback!: () => Promise<unknown>;
  const extension = defineExtension({manifest: {version: 1, name: "throws", globals: ["hold"]}, setup() {
    return {globals: {hold: declareHostOperation(value => {callback = value; throw new Error("failed");}, "re-issue")}};
  }});
  const realm = createRealm({extensions: [extension]});
  try {
    expect(await realm.evaluate('try { hold(() => 7); } catch (error) { if (error.message !== "failed") throw error; }')).toMatchObject({ok: true});
    expect(await callback()).toBe(7);
    realm.releaseCallback(callback);
    expect(JSON.parse(await dump(realm)).rootScope).toBeDefined();
  } finally {await realm.close();}
});
