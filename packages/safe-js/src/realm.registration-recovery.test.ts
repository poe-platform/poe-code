import {expect, it, vi} from "vitest";
import {Budget, createRealm, declareHostOperation, defineExtension, dump, run, type RunSnapshot} from "./index.js";

it.each([false, true])("reconnects retained guest references from a completed registration (async=%s)", async asynchronous => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    let saved: unknown[] = [];
    const register = vi.fn((...args: unknown[]) => {saved = args; return asynchronous ? Promise.resolve(7) : 7;});
    const reconnect = vi.fn((args: readonly unknown[], outcome: any) => {expect(outcome).toMatchObject({status: "fulfilled", value: 7}); saved = [...args];});
    const extension = defineExtension({manifest: {version: 1, name: "references", globals: ["register", "read"], capabilities: ["guest:retain"]}, setup(context) {
      const operation = declareHostOperation(register, "read-side-effect", {onReplay: reconnect});
      return {globals: {register: context.retainGuestArguments(operation, 0), read: () => saved}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["guest:retain"]});
    try {
      expect(await realm.evaluate(cycle === 0
        ? "var object = {value: 1}; var symbol = Symbol('key'); var fn = () => object; await register(object, object, symbol, fn); object.value = 9; return 1;"
        : "return 1;")).toMatchObject({ok: true, returnValue: 1});
      expect(register).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
      expect(reconnect).toHaveBeenCalledTimes(cycle === 0 ? 0 : 1);
      expect(await realm.evaluate("var restored = read(); return [restored[0] === object, restored[1] === object, restored[2] === symbol, restored[3] === fn, restored[0].value];"))
        .toMatchObject({ok: true, returnValue: [true, true, true, true, 9]});
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});

it("reconnects an independently retained callback after its registration completed", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    let callback: unknown;
    const register = vi.fn((value: unknown) => {callback = value;});
    const reconnect = vi.fn((args: readonly unknown[]) => {callback = args[0];});
    const extension = defineExtension({manifest: {version: 1, name: "callbacks", globals: ["register"], capabilities: ["guest:retain"]}, setup(context) {
      return {globals: {register: context.retainCallbackArguments(declareHostOperation(register, "read-side-effect", {onReplay: reconnect}))}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["guest:retain"]});
    try {
      expect(await realm.evaluate(cycle === 0 ? "var count = 0; register(() => ++count); return count;" : "return count;"))
        .toMatchObject({ok: true, returnValue: cycle});
      expect(register).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
      expect(reconnect).toHaveBeenCalledTimes(cycle === 0 ? 0 : 1);
      expect(await realm.invokeCallback(callback)).toBe(cycle + 1);
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});

it("requires the saved registration's recovery and retention declarations", async () => {
  const make = (snapshot?: RunSnapshot, mode = "valid") => {
    const reconnect = vi.fn(() => {
      if (mode === "throws") throw new Error("cannot reconnect");
      if (mode === "async") return Promise.resolve();
    });
    const extension = defineExtension({manifest: {version: 1, name: "declaration", globals: ["register"], capabilities: ["guest:retain"]}, setup(context) {
      const operation = declareHostOperation(() => 7, "read-side-effect", mode === "missing" ? {} : {onReplay: reconnect});
      return {globals: {register: context.retainGuestArguments(context.retainCallbackArguments(operation), mode === "changed" ? 0 : 1)}};
    }});
    return {realm: createRealm({snapshot, extensions: [extension], grants: ["guest:retain"]}), reconnect};
  };
  const first = make();
  try {
    expect(await first.realm.evaluate("register(() => 1, {value: 9}); return 7;")).toMatchObject({ok: true, returnValue: 7});
    const snapshot = JSON.parse(await dump(first.realm));
    for (const mode of ["missing", "changed", "throws", "async"]) {
      const {realm, reconnect} = make(snapshot, mode);
      try {
        await expect(realm.evaluate("try {return 1;} catch {return 'caught';}"))
          .rejects.toThrow(/recovery hook|retained argument declaration|cannot reconnect|synchronously/);
        expect(reconnect).toHaveBeenCalledTimes(mode === "missing" || mode === "changed" ? 0 : 1);
      } finally {await realm.close();}
    }
    const invalid = structuredClone(snapshot);
    let changed = 0;
    const pending = [invalid];
    while (pending.length > 0) {
      const value = pending.pop();
      if (value === null || typeof value !== "object") continue;
      if (value.retainedRecovery === true) {value.retainedRecovery = false; changed++;}
      pending.push(...Object.values(value));
    }
    expect(changed).toBe(1);
    const {realm} = make(invalid);
    try {await expect(realm.evaluate("return 1;")).rejects.toThrow(/retained resource recovery/);}
    finally {await realm.close();}
  } finally {await first.realm.close();}
});

it.each(["run", "module", "realm", "classic"])("reconnects completed registrations while %s execution is suspended", async mode => {
  let snapshot: RunSnapshot | undefined;
  const body = "var target = {value: 1}; var callback = () => ++target.value; register(callback, target); target.value = 9; await wait();";
  const result = "read()[0] === callback && read()[1] === target ? target.value : -1";
  const source = mode === "classic" ? `async function start(){${body} globalThis.answer = ${result};} start().then(done);`
    : `${body} ${mode === "module" ? "export const answer =" : "return"} ${result};`;
  for (let cycle = 0; cycle < 3; cycle++) {
    let saved: readonly unknown[] = [];
    const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(), done = Promise.withResolvers<void>();
    const register = vi.fn((...args: unknown[]) => {saved = args;});
    const reconnect = vi.fn((args: readonly unknown[]) => {saved = args;});
    const extension = defineExtension({manifest: {version: 1, name: "suspended", globals: ["register", "read"], capabilities: ["guest:retain"]}, setup(context) {
      return {globals: {
        register: context.retainGuestArguments(context.retainCallbackArguments(declareHostOperation(register, "read-side-effect", {onReplay: reconnect})), 1),
        read: () => saved
      }};
    }});
    const options = {snapshot, extensions: [extension], grants: ["guest:retain"], bindings: {
      wait: declareHostOperation(() => {entered.resolve(); return finish.promise;}, "re-issue"), done: () => done.resolve()
    }};
    const realm = ["realm", "classic"].includes(mode)
      ? createRealm({...options, ...(snapshot === undefined ? {classicScripts: mode === "classic"} : {})}) : undefined;
    const task = realm === undefined ? run(source, {...options, ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {})})
      : realm.evaluate(cycle === 0 ? source : mode === "classic" ? "" : `return ${result};`);
    const control = realm ?? task as ReturnType<typeof run>;
    try {
      await Promise.race([entered.promise, task.then(value => {if (mode !== "classic" || !value.ok) throw new Error(JSON.stringify(value)); return entered.promise;})]);
      await control.pause(); snapshot = JSON.parse(await dump(control));
      expect(register).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
      expect(reconnect).toHaveBeenCalledTimes(cycle === 0 ? 0 : 1);
    } finally {
      control.resume(); finish.resolve();
      try {
        const value = await task; expect(value).toMatchObject({ok: true});
        if (mode === "classic") {await done.promise; expect(await realm!.evaluate("answer;")).toMatchObject({returnValue: 9});}
        else expect(mode === "module" ? value.returnValue.answer : value.returnValue).toBe(9);
      } finally {await realm?.close();}
    }
  }
});

it("preserves an async callback already waiting after its registration completed", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    let callback: unknown;
    const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(), done = Promise.withResolvers<void>();
    const extension = defineExtension({manifest: {version: 1, name: "pending-callback", globals: ["register"], capabilities: ["guest:retain"]}, setup(context) {
      return {globals: {register: context.retainCallbackArguments(declareHostOperation(value => {callback = value;}, "read-side-effect", {
        onReplay: args => {callback = args[0];}
      }))}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["guest:retain"], bindings: {
      wait: declareHostOperation(() => {entered.resolve(); return finish.promise;}, "re-issue"), done: () => done.resolve()
    }});
    let invocation: Promise<unknown> | undefined;
    try {
      expect(await realm.evaluate(cycle === 0
        ? "var count = 0; register(async () => {count++; await wait(); count++; done(); return count;}); return count;"
        : "return count;")).toMatchObject({ok: true, returnValue: cycle === 0 ? 0 : 1});
      if (cycle === 0) {
        const started = realm.startCallback(callback);
        invocation = started.result;
        await started.synchronous;
      }
      await entered.promise;
      await realm.pause(); snapshot = JSON.parse(await dump(realm));
      realm.resume(); finish.resolve(); await done.promise;
      if (invocation !== undefined) expect(await invocation).toBe(2);
      expect(await realm.evaluate("return count;")).toMatchObject({ok: true, returnValue: 2});
      expect(await realm.invokeCallback(callback)).toBe(4);
    } finally {realm.resume(); finish.resolve(); await invocation?.catch(() => undefined); await realm.close();}
  }
});

it("preserves recovery ownership when a restored pending registration completes", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    let saved: unknown;
    const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
    const register = vi.fn((value: unknown) => {saved = value; entered.resolve(); return finish.promise;});
    const reconnect = vi.fn((args: readonly unknown[]) => {saved = args[0];});
    const extension = defineExtension({manifest: {version: 1, name: "transition", globals: ["register", "read"], capabilities: ["guest:retain"]}, setup(context) {
      return {globals: {register: context.retainGuestArguments(declareHostOperation(register, "re-issue", {onReplay: reconnect}), 0), read: () => saved}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["guest:retain"]});
    const task = realm.evaluate(cycle === 0 ? "var target = {}; await register(target); return read() === target;" : "return read() === target;");
    try {
      if (cycle < 2) await Promise.race([entered.promise, task.then(value => {throw new Error(JSON.stringify(value));})]);
      if (cycle === 0) {await realm.pause(); snapshot = JSON.parse(await dump(realm)); realm.resume();}
      finish.resolve(); expect(await task).toMatchObject({ok: true, returnValue: true});
      expect(register).toHaveBeenCalledTimes(cycle < 2 ? 1 : 0);
      expect(reconnect).toHaveBeenCalledTimes(cycle < 2 ? 0 : 1);
      if (cycle > 0) snapshot = JSON.parse(await dump(realm));
    } finally {realm.resume(); finish.resolve(); await task.catch(() => undefined); await realm.close();}
  }
});

it("reconnects completed registration after a budget failure without repeating it", async () => {
  let saved: unknown;
  const register = vi.fn((value: unknown) => {saved = value;});
  const reconnect = vi.fn((args: readonly unknown[]) => {saved = args[0];});
  const extension = defineExtension({manifest: {version: 1, name: "budget", globals: ["register", "read"], capabilities: ["guest:retain"]}, setup(context) {
    return {globals: {register: context.retainGuestArguments(declareHostOperation(register, "read-side-effect", {onReplay: reconnect}), 0), read: () => saved}};
  }});
  const options = {extensions: [extension], grants: ["guest:retain"]};
  const source = "var target = {value: 9}; register(target); for (let i = 0; i < 1000; i++) {} return read() === target;";
  const task = run(source, {...options, budget: new Budget({maxSteps: 1000})});
  await expect(task).rejects.toMatchObject({budget: "steps"});
  expect(register).toHaveBeenCalledOnce();
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  register.mockClear();
  expect(await run(source, {...options, snapshot})).toMatchObject({ok: true, returnValue: true});
  expect(register).not.toHaveBeenCalled(); expect(reconnect).toHaveBeenCalledOnce();
});
