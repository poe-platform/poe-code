import {expect, it, vi} from "vitest";
import {createRealm, declareHostOperation, defineExtension, dump, run, type GuestReference, type RunSnapshot} from "./index.js";

it.each([false, true])("reconnects shared storage and distinct guest wrappers (released=%s)", async released => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const native = new SharedArrayBuffer(16);
    Atomics.store(new Int32Array(native), 0, 10 + cycle);
    let reference!: GuestReference;
    const read = vi.fn(() => reference);
    const extension = defineExtension({manifest: {version: 1, name: "shared", globals: ["read", "release"], capabilities: ["array-buffer:share"]}, setup(context) {
      reference = context.createArrayBufferReference(native);
      return {globals: {read, release: () => context.releaseGuestReference(reference)}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["array-buffer:share"],
      hostInputIdentity: {id: value => {expect(value).toBe(reference); return "shared";}, resolve: () => reference}});
    try {
      expect(await realm.evaluate(cycle === 0
        ? `var buffer = read(); var copy = structuredClone(buffer); var view = new Int32Array(copy); buffer.owner = view; copy.owner = buffer; ${released ? "release();" : ""} return Atomics.load(view, 0);`
        : "return Atomics.load(view, 0);")).toMatchObject({ok: true, returnValue: 10 + cycle});
      expect(await realm.evaluate("Atomics.add(view, 1, 1); return [buffer !== copy, view.buffer === copy, buffer.owner === view, copy.owner === buffer, new Int32Array(buffer)[1]];"))
        .toMatchObject({ok: true, returnValue: [true, true, true, true, 1]});
      expect(Atomics.load(new Int32Array(native), 1)).toBe(1);
      expect(read).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
      if (!released) expect(await realm.evaluate("return read() === buffer;")).toMatchObject({ok: true, returnValue: true});
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});

it("preserves backing relationships supplied for separately identified native wrappers", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const first = new SharedArrayBuffer(4), second = structuredClone(first);
    new Int32Array(first)[0] = cycle + 10;
    let references: GuestReference[] = [];
    const extension = defineExtension({manifest: {version: 1, name: "native-aliases", globals: ["read"], capabilities: ["array-buffer:share"]}, setup(context) {
      references = [context.createArrayBufferReference(first), context.createArrayBufferReference(second)];
      return {globals: {read: (index: number) => references[index]}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["array-buffer:share"], hostInputIdentity: {
      id: value => String(references.indexOf(value as GuestReference)), resolve: id => references[Number(id)]
    }});
    try {
      expect(await realm.evaluate(cycle === 0
        ? "var a = read(0); var b = read(1); Atomics.add(new Int32Array(a), 0, 1); return [a !== b, new Int32Array(b)[0]];"
        : "Atomics.add(new Int32Array(a), 0, 1); return [a !== b, new Int32Array(b)[0]];"))
        .toMatchObject({ok: true, returnValue: [true, cycle + 11]});
      expect(new Int32Array(second)[0]).toBe(cycle + 11);
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});

it("reconnects shared storage when only a cloned wrapper survives release", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const native = new SharedArrayBuffer(4); new Int32Array(native)[0] = cycle + 3;
    let reference!: GuestReference;
    const extension = defineExtension({manifest: {version: 1, name: "clone-only", globals: ["read", "release"], capabilities: ["array-buffer:share"]}, setup(context) {
      reference = context.createArrayBufferReference(native);
      return {globals: {read: () => reference, release: () => context.releaseGuestReference(reference)}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["array-buffer:share"],
      hostInputIdentity: {id: () => "shared", resolve: () => reference}});
    try {
      expect(await realm.evaluate(cycle === 0
        ? "var copy = structuredClone(read()); release(); return new Int32Array(copy)[0];"
        : "return new Int32Array(copy)[0];")).toMatchObject({ok: true, returnValue: cycle + 3});
      snapshot = JSON.parse(await dump(realm));
      if (cycle === 0) expect(Object.values(snapshot!.heap ?? {}).some((node: any) => node.blockIdentity === "shared")).toBe(true);
    } finally {await realm.close();}
  }
});

it("rejects incompatible shared storage and malformed live backing records", async () => {
  const make = (snapshot?: RunSnapshot, mode = "valid") => {
    let reference!: GuestReference;
    const extension = defineExtension({manifest: {version: 1, name: "invalid", globals: ["read"], capabilities: ["array-buffer:share"]}, setup(context) {
      reference = context.createArrayBufferReference(mode === "ordinary" ? new ArrayBuffer(8)
        : new SharedArrayBuffer(mode === "short" ? 4 : 8, {maxByteLength: mode === "capacity" ? 32 : 16}));
      return {globals: {read: () => reference}};
    }});
    return createRealm({snapshot, extensions: [extension], grants: ["array-buffer:share"],
      hostInputIdentity: mode === "missing" ? undefined : {id: () => "shared", resolve: () => reference}});
  };
  const first = make();
  try {
    expect(await first.evaluate("var buffer = read(); return buffer.byteLength;")).toMatchObject({ok: true, returnValue: 8});
    const snapshot = JSON.parse(await dump(first));
    for (const mode of ["ordinary", "short", "capacity", "missing"]) {
      const restored = make(snapshot, mode);
      try {await expect(restored.evaluate("return buffer.byteLength;")).rejects.toThrow(/shared|identity|reference/i);}
      finally {await restored.close();}
    }
    for (const fields of [{identity: ""}, {byteLength: -1}, {byteLength: 1.5}, {maxByteLength: 4}, {bytes: []}, {blockIdentity: "shared"}, {detached: true}]) {
      const invalid = structuredClone(snapshot);
      const node = Object.values(invalid.heap).find((node: any) => node.kind === "sharedarraybuffer" && node.identity) as any;
      Object.assign(node, fields);
      const restored = make(invalid);
      try {await expect(restored.evaluate("return buffer.byteLength;")).rejects.toThrow(/shared|storage|snapshot/i);}
      finally {await restored.close();}
    }
  } finally {await first.close();}
});

it("reconnects a pending atomic wait without restoring old shared bytes", async () => {
  let snapshot: RunSnapshot | undefined;
  const source = "var buffer = read(); var view = new Int32Array(buffer); var waiting = Atomics.waitAsync(view, 0, 0).value; await park(); return [await waiting, Atomics.load(view, 0)];";
  for (let cycle = 0; cycle < 3; cycle++) {
    const native = new SharedArrayBuffer(4); Atomics.store(new Int32Array(native), 0, cycle);
    let reference!: GuestReference;
    const read = vi.fn(() => reference), controller = new AbortController();
    const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
    const extension = defineExtension({manifest: {version: 1, name: "waiter", globals: ["read"], capabilities: ["array-buffer:share"]}, setup(context) {
      reference = context.createArrayBufferReference(native); return {globals: {read}};
    }});
    const task = run(source, {snapshot, signal: controller.signal, extensions: [extension], grants: ["array-buffer:share"],
      bindings: {park: declareHostOperation(() => {entered.resolve(); return finish.promise;}, "re-issue")},
      hostInputIdentity: {id: () => "shared", resolve: () => reference}});
    void task.catch(() => undefined);
    try {
      await Promise.race([entered.promise, task.then(value => {throw new Error(JSON.stringify(value));})]);
      await task.pause();
      snapshot = JSON.parse(await dump(task));
      expect(Object.values(snapshot!.heap ?? {}).some((node: any) => node.kind === "pending-promise" && node.atomicWait)).toBe(true);
      expect(Atomics.notify(new Int32Array(native), 0)).toBe(1);
      task.resume(); finish.resolve();
      expect(await task).toMatchObject({ok: true, returnValue: ["ok", cycle]});
      expect(read).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
    } finally {finish.resolve(); controller.abort(); await task.catch(() => undefined);}
  }
});

it("reconciles pending host writes against current shared storage", async () => {
  const make = (snapshot?: RunSnapshot) => {
    const native = new SharedArrayBuffer(8); Atomics.store(new Int32Array(native), 0, snapshot === undefined ? 3 : 20);
    let reference!: GuestReference;
    const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<number>();
    const hold = vi.fn(() => {entered.resolve(); return finish.promise;});
    const extension = defineExtension({manifest: {version: 1, name: "writer", globals: ["read"], capabilities: ["array-buffer:share"]}, setup(context) {
      reference = context.createArrayBufferReference(native); return {globals: {read: () => reference}};
    }});
    const reconcile = vi.fn((request, context) => {
      const [first, second] = context.arguments as Int32Array[];
      expect(Atomics.load(first, 0)).toBe(20);
      Atomics.store(first, 0, 21);
      expect(Atomics.load(second, 0)).toBe(21);
      expect(Atomics.load(new Int32Array(native), 0)).toBe(21);
      return {...request, callbackDisposition: "joined" as const, outcome: {status: "fulfilled" as const, value: context.toSandboxValue(7)}};
    });
    const source = "var buffer = read(); var first = new Int32Array(buffer); var second = new Int32Array(structuredClone(buffer)); await hold(first, second); return [Atomics.load(first, 0), Atomics.load(second, 0), first.buffer !== second.buffer];";
    const task = run(source, {snapshot, extensions: [extension], grants: ["array-buffer:share"],
      hostInputIdentity: {id: () => "shared", resolve: () => reference},
      bindings: {hold: declareHostOperation(hold, "read-side-effect")}, hostCallResumeProvider: reconcile});
    return {task, entered: entered.promise, finish, hold, reconcile};
  };
  const first = make();
  try {
    await Promise.race([first.entered, first.task.then(value => {throw new Error(JSON.stringify(value));})]);
    await first.task.pause();
    const snapshot = JSON.parse(await dump(first.task));
    const restored = make(snapshot);
    expect(await restored.task).toMatchObject({ok: true, returnValue: [21, 21, true]});
    expect(restored.hold).not.toHaveBeenCalled(); expect(restored.reconcile).toHaveBeenCalledOnce();
    first.task.resume(); first.finish.resolve(7);
    expect(await first.task).toMatchObject({ok: true, returnValue: [3, 3, true]});
  } finally {
    if (first.task.executionState === "paused") first.task.resume();
    first.finish.resolve(7); await first.task.catch(() => undefined);
  }
});

it("retains tracking and fixed views when host shared storage grows between restorations", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const native = new SharedArrayBuffer(16 + cycle * 8, {maxByteLength: 32});
    let reference!: GuestReference;
    const extension = defineExtension({manifest: {version: 1, name: "growth", globals: ["read"], capabilities: ["array-buffer:share"]}, setup(context) {
      reference = context.createArrayBufferReference(native); return {globals: {read: () => reference}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["array-buffer:share"],
      hostInputIdentity: {id: () => "shared", resolve: () => reference}});
    try {
      expect(await realm.evaluate(cycle === 0
        ? "var buffer = read(); var copy = structuredClone(buffer); var tracking = new Uint8Array(copy); var fixed = new Uint8Array(buffer, 0, 4); return [tracking.length, fixed.length, buffer.growable, copy.maxByteLength];"
        : "return [tracking.length, fixed.length, buffer.growable, copy.maxByteLength];"))
        .toMatchObject({ok: true, returnValue: [16 + cycle * 8, 4, true, 32]});
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});

it.each(["run", "module", "realm", "classic"])("reconnects shared buffers during suspended %s execution", async mode => {
  let snapshot: RunSnapshot | undefined;
  const body = "var buffer = read(); var view = new Int32Array(structuredClone(buffer)); Atomics.store(view, 0, 7); await wait();";
  const source = mode === "classic" ? `async function start(){${body} globalThis.answer = Atomics.load(view, 0);} start().then(done);`
    : `${body} ${mode === "module" ? "export const answer =" : "return"} Atomics.load(view, 0);`;
  for (let cycle = 0; cycle < 3; cycle++) {
    const native = new SharedArrayBuffer(8); Atomics.store(new Int32Array(native), 0, 20 + cycle);
    let reference!: GuestReference;
    const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(), done = Promise.withResolvers<void>();
    const read = vi.fn(() => reference);
    const extension = defineExtension({manifest: {version: 1, name: "suspended", globals: ["read"], capabilities: ["array-buffer:share"]}, setup(context) {
      reference = context.createArrayBufferReference(native); return {globals: {read}};
    }});
    const options = {snapshot, extensions: [extension], grants: ["array-buffer:share"],
      hostInputIdentity: {id: () => "shared", resolve: () => reference}, bindings: {
        wait: declareHostOperation(() => {entered.resolve(); return finish.promise;}, "re-issue"), done: () => done.resolve()
      }};
    const realm = mode === "realm" || mode === "classic"
      ? createRealm({...options, ...(snapshot === undefined ? {classicScripts: mode === "classic"} : {})}) : undefined;
    const task = realm === undefined ? run(source, {...options, ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {})})
      : realm.evaluate(cycle === 0 ? source : mode === "classic" ? "" : "return Atomics.load(view, 0);");
    const control = realm ?? task as ReturnType<typeof run>;
    try {
      await Promise.race([entered.promise, task.then(value => {if (mode !== "classic" || !value.ok) throw new Error(JSON.stringify(value)); return entered.promise;})]);
      await control.pause(); snapshot = JSON.parse(await dump(control));
      expect(read).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
    } finally {
      control.resume(); finish.resolve();
      try {
        const value = await task; expect(value).toMatchObject({ok: true});
        const expected = cycle === 0 ? 7 : 20 + cycle;
        if (mode === "classic") {await done.promise; expect(await realm!.evaluate("answer;")).toMatchObject({returnValue: expected});}
        else expect(mode === "module" ? value.returnValue.answer : value.returnValue).toBe(expected);
        expect(Atomics.load(new Int32Array(native), 0)).toBe(expected);
      } finally {await realm?.close();}
    }
  }
});
