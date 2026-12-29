import {expect, it, vi} from "vitest";
import {createRealm, defineExtension, dump, run} from "./index.js";

const noop = defineExtension({manifest: {version: 1, name: "noop", globals: [], capabilities: []}, setup() {return {};}});

it.each(["plain", "extension", "override"])("checkpoints ordinary host functions in a %s run", async mode => {
  const integration = mode === "extension" ? {extensions: [noop]} : mode === "override" ? {builtinOverrides: {}} : {};
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<number>();
  const effect = vi.fn();
  const source = "effect(); return 1 + await wait();";
  const original = run(source, {...integration, bindings: {effect, wait: () => {entered.resolve(); return gate.promise;}}});
  try {
    await entered.promise;
    await original.pause();
    const snapshot = JSON.parse(await dump(original));
    expect(snapshot.execution).toBeDefined();
    for (let cycle=0;cycle<2;cycle++) {
      const restoredEffect = vi.fn();
      const wait = vi.fn(async () => 8);
      expect(await run(source, {...integration, snapshot, bindings: {effect: restoredEffect, wait}}))
        .toMatchObject({ok: true, returnValue: 9});
      expect(restoredEffect).not.toHaveBeenCalled();
      expect(wait).toHaveBeenCalledOnce();
    }
  } finally {
    gate.resolve(8);
    original.resume();
    await original;
  }
  expect(effect).toHaveBeenCalledOnce();
});

it("retains an ordinary extension host function callback outcome across restore", async () => {
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<number>();
  const source = 'let calls=0; const result=await host(() => ++calls); return [result,calls];';
  const original = run(source, {extensions: [noop], bindings: {host: async (callback: () => number) => {
    await callback(); entered.resolve(); return gate.promise;
  }}});
  try {
    await entered.promise;
    await original.pause();
    const snapshot = JSON.parse(await dump(original));
    expect(await run(source, {extensions: [noop], snapshot, bindings: {host: async (callback: () => number) => {
      expect(await callback()).toBe(1); return 5;
    }}})).toMatchObject({ok: true, returnValue: [5,1]});
  } finally {gate.resolve(5); original.resume(); await original;}
});

it.each(["number", "function", "callback"])("preserves persistent realm module policies for a %s result after restore", async kind => {
  let callback: unknown;
  const modules = {host: {read: (value?: unknown) => {
    callback = value;
    return kind === "function" ? () => 5 : 5;
  }}};
  let realm = createRealm({modules});
  try {
    await realm.evaluate('import {read} from "host";');
    for (let cycle = 0; cycle < 3; cycle++) {
      expect(await realm.evaluate(kind === "function" ? "return read()();" : kind === "callback"
        ? "return read(() => 7);" : "return read();")).toMatchObject({ok: true, returnValue: 5});
      if (kind === "callback") {
        expect(await realm.invokeCallback(callback)).toBe(7);
        realm.releaseCallback(callback);
      }
      const snapshot = JSON.parse(await dump(realm));
      expect(snapshot.replay.calls).toHaveLength(0);
      await realm.close();
      realm = createRealm({modules, snapshot});
    }
  } finally {await realm.close();}
});

it("creates a host constructor during one-shot execution as well as setup", async () => {
  const extension = defineExtension({
    manifest: {version: 1, name: "factory", globals: ["make"]},
    setup(context) {
      return {globals: {make: () => context.createHostConstructor("Factory", () =>
        context.createHostObject({properties: {value: {get: () => 42}}}))}};
    }
  });
  expect(await run("const Factory = make(); return new Factory().value;", {extensions: [extension]}))
    .toMatchObject({ok: true, returnValue: 42});
});
