import {expect, it, vi} from "vitest";
import {createRealm, declareHostOperation, defineExtension, dump, run, type RunSnapshot} from "./index.js";

it.each([false, true])("recovers a callback exposed by a rejected registration (async=%s)", async asynchronous => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    let callback!: () => Promise<unknown>;
    const register = vi.fn((value: typeof callback) => {
      callback = value;
      const error = new TypeError("registration failed");
      if (asynchronous) return Promise.reject(error);
      throw error;
    });
    const reconnect = vi.fn((args: readonly unknown[], outcome: any) => {
      expect(outcome.status).toBe("rejected");
      callback = args[0] as typeof callback;
    });
    const extension = defineExtension({manifest: {version: 1, name: "rejected", globals: ["register"]}, setup() {
      return {globals: {register: declareHostOperation(register, "read-side-effect", {onReplay: reconnect})}};
    }});
    const realm = createRealm({snapshot, extensions: [extension]});
    try {
      expect(await realm.evaluate(cycle === 0
        ? 'var count = 0; var caught; try { await register(() => ++count); } catch (error) { caught = error.message; } return [count, caught];'
        : 'return [count, caught];')).toMatchObject({ok: true, returnValue: [cycle, "registration failed"]});
      expect(register).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
      expect(reconnect).toHaveBeenCalledTimes(cycle === 0 ? 0 : 1);
      expect(await callback()).toBe(cycle + 1);
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});

it("reconnects host state changed before a synchronous registration throws", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    let saved: unknown;
    const register = vi.fn((value: unknown) => {saved = value; throw new Error("saved before failure");});
    const reconnect = vi.fn((args: readonly unknown[]) => {saved = args[0];});
    const realm = createRealm({snapshot, bindings: {
      register: declareHostOperation(register, "read-side-effect", {onReplay: reconnect}), read: () => saved
    }});
    try {
      expect(await realm.evaluate(cycle === 0 ? "try {register(7);} catch {} return read();" : "return read();"))
        .toMatchObject({ok: true, returnValue: 7});
      expect(register).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
      expect(reconnect).toHaveBeenCalledTimes(cycle === 0 ? 0 : 1);
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});

it.each([false, true])("keeps rejected registration recovery-hook failures fatal (async=%s)", async asynchronous => {
  const first = createRealm({bindings: {
    register: declareHostOperation(() => {throw new Error("handled");}, "read-side-effect", {onReplay: () => {}})
  }});
  try {
    expect(await first.evaluate("try {register();} catch {} return 7;")).toMatchObject({ok: true, returnValue: 7});
    const snapshot = JSON.parse(await dump(first));
    const hook = vi.fn(() => {if (asynchronous) return Promise.resolve(); throw new Error("reconnection failed");});
    const restored = createRealm({snapshot, bindings: {
      register: declareHostOperation(() => {throw new Error("must not repeat");}, "read-side-effect", {onReplay: hook})
    }});
    try {
      await expect(restored.evaluate("try {return 1;} catch {return 2;}"))
        .rejects.toThrow(asynchronous ? /synchronously/ : /reconnection failed/);
      expect(hook).toHaveBeenCalledOnce();
    } finally {await restored.close();}
  } finally {await first.close();}
});

it.each(["run", "module", "realm", "classic"])("recovers rejected registration during suspended %s execution", async mode => {
  let snapshot: RunSnapshot | undefined;
  const body = 'var count = 0; try {register(() => ++count);} catch {} await wait();';
  const source = mode === "classic" ? `async function start(){${body} globalThis.answer = count;} start().then(done);`
    : `${body} ${mode === "module" ? "export const answer =" : "return"} count;`;
  for (let cycle = 0; cycle < 3; cycle++) {
    let callback!: () => Promise<unknown>;
    const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(), done = Promise.withResolvers<void>();
    const register = vi.fn((value: typeof callback) => {callback = value; throw new Error("failed");});
    const reconnect = vi.fn((args: readonly unknown[]) => {callback = args[0] as typeof callback;});
    const options = {snapshot, bindings: {
      register: declareHostOperation(register, "read-side-effect", {onReplay: reconnect}),
      wait: declareHostOperation(() => {entered.resolve(); return finish.promise;}, "re-issue"), done: () => done.resolve()
    }};
    const realm = mode === "realm" || mode === "classic"
      ? createRealm({...options, ...(snapshot === undefined ? {classicScripts: mode === "classic"} : {})}) : undefined;
    const task = realm === undefined ? run(source, {...options, ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {})})
      : realm.evaluate(cycle === 0 ? source : mode === "classic" ? "" : "return count;");
    const control = realm ?? task as ReturnType<typeof run>;
    try {
      await Promise.race([entered.promise, task.then(value => {if (mode !== "classic" || !value.ok) throw new Error(JSON.stringify(value)); return entered.promise;})]);
      expect(await callback()).toBe(cycle + 1);
      await control.pause(); snapshot = JSON.parse(await dump(control));
      expect(register).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
      expect(reconnect).toHaveBeenCalledTimes(cycle === 0 ? 0 : 1);
    } finally {
      control.resume(); finish.resolve();
      try {
        const value = await task; expect(value).toMatchObject({ok: true});
        if (mode === "classic") {await done.promise; expect(await realm!.evaluate("answer;")).toMatchObject({returnValue: cycle + 1});}
        else expect(mode === "module" ? value.returnValue.answer : value.returnValue).toBe(cycle + 1);
      } finally {await realm?.close();}
    }
  }
});
