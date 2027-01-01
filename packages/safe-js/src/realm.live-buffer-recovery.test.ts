import {expect, it, vi} from "vitest";
import {Budget, createRealm, declareHostOperation, defineExtension, dump, run, type GuestReference, type RunSnapshot} from "./index.js";

it.each([false, true])("reconnects native buffer storage and guest aliases after checkpoint (release=%s)", async release => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const buffer = new ArrayBuffer(16);
    new Uint8Array(buffer)[0] = 10 + cycle;
    let reference!: GuestReference;
    const read = vi.fn(() => reference);
    const extension = defineExtension({manifest: {version: 1, name: "buffer", globals: ["read", "release"], capabilities: ["array-buffer:share"]}, setup(context) {
      reference = context.createArrayBufferReference(buffer);
      return {globals: {read, release: () => context.releaseGuestReference(reference)}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["array-buffer:share"], hostInputIdentity: {
      id: value => {expect(value).toBe(reference); return "buffer";}, resolve: () => reference
    }});
    try {
      expect(await realm.evaluate(cycle === 0
        ? `var buffer = read(); var view = new Uint8Array(buffer); var data = new DataView(buffer); buffer.owner = view; ${release ? "release();" : ""} return view[0];`
        : "return view[0];")).toMatchObject({ok: true, returnValue: 10 + cycle});
      expect(read).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
      expect(await realm.evaluate("view[1]++; return [view.buffer === buffer, data.buffer === buffer, buffer.owner === view, data.getUint8(1)];"))
        .toMatchObject({ok: true, returnValue: [true, true, true, 1]});
      expect(new Uint8Array(buffer)[1]).toBe(1);
      snapshot = JSON.parse(await dump(realm));
      expect(read).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
    } finally {await realm.close();}
  }
});

it("restores detached live-buffer aliases without recreating transferred storage", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const native = new ArrayBuffer(cycle === 0 ? 8 : 0);
    let reference!: GuestReference;
    const extension = defineExtension({manifest: {version: 1, name: "detached", globals: ["read"], capabilities: ["array-buffer:share"]}, setup(context) {
      reference = context.createArrayBufferReference(native);
      return {globals: {read: () => reference}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["array-buffer:share"],
      hostInputIdentity: {id: () => "buffer", resolve: () => reference}});
    try {
      expect(await realm.evaluate(cycle === 0
        ? "var buffer = read(); var view = new Uint8Array(buffer); view[0] = 7; var copied = buffer.transfer(); return [buffer.detached, view.length, view.buffer === buffer, new Uint8Array(copied)[0]];"
        : "return [buffer.detached, view.length, view.buffer === buffer, new Uint8Array(copied)[0]];"))
        .toMatchObject({ok: true, returnValue: [true, 0, true, 7]});
      expect(native.detached).toBe(true);
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});


it.each(["run", "module", "realm", "classic"])("reconnects a live buffer while suspended in %s", async mode => {
  let snapshot: RunSnapshot | undefined;
  const body = "var view = new Uint8Array(read()); view[0] = 7; await wait();";
  const source = mode === "classic" ? `async function start() {${body} globalThis.answer = view[0];} start().then(done);`
    : `${body} ${mode === "module" ? "export const answer = view[0];" : "return view[0];"}`;
  for (let cycle = 0; cycle < 3; cycle++) {
    const buffer = new ArrayBuffer(8); new Uint8Array(buffer)[0] = 20 + cycle;
    let reference!: GuestReference;
    const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(), done = Promise.withResolvers<void>();
    const read = vi.fn(() => {if (cycle > 0) throw new Error("Repeated completed getter"); return reference;});
    const extension = defineExtension({manifest: {version: 1, name: "buffer", globals: ["read"], capabilities: ["array-buffer:share"]}, setup(context) {
      reference = context.createArrayBufferReference(buffer); return {globals: {read}};
    }});
    const options = {snapshot, extensions: [extension], grants: ["array-buffer:share"],
      hostInputIdentity: {id: () => "buffer", resolve: () => reference},
      bindings: {wait: declareHostOperation(() => {entered.resolve(); return finish.promise;}, "re-issue"), done: () => done.resolve()}};
    const realm = ["realm", "classic"].includes(mode)
      ? createRealm({...options, ...(snapshot === undefined ? {classicScripts: mode === "classic"} : {})}) : undefined;
    const task = realm === undefined ? run(source, {...options, ...(mode === "module" ? {sourceType: "module" as const, filename: "entry"} : {})})
      : realm.evaluate(cycle === 0 ? source : mode === "classic" ? "" : "return view[0];");
    const control = realm ?? task as ReturnType<typeof run>;
    try {
      await Promise.race([entered.promise, task.then(result => {
        if (mode !== "classic" || !result.ok) throw new Error(JSON.stringify(result));
        return entered.promise;
      })]);
      await control.pause(); snapshot = JSON.parse(await dump(control));
      expect(read).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
    } finally {
      control.resume(); finish.resolve();
      try {
        const result = await task; expect(result).toMatchObject({ok: true});
        const expected = cycle === 0 ? 7 : 20 + cycle;
        if (mode === "classic") {await done.promise; expect(await realm!.evaluate("answer;")).toMatchObject({returnValue: expected});}
        else expect(mode === "module" ? result.returnValue.answer : result.returnValue).toBe(expected);
        expect(new Uint8Array(buffer)[0]).toBe(expected);
      } finally {await realm?.close();}
    }
  }
});

it("rejects invalid identities, incompatible buffers and malformed live storage", async () => {
  const make = (snapshot?: RunSnapshot, mode = "valid") => {
    let reference!: GuestReference;
    const extension = defineExtension({manifest: {version: 1, name: "buffer", globals: ["read"], capabilities: ["array-buffer:share"]}, setup(context) {
      reference = mode === "wrong-kind" ? context.createHostConstructor("Other", () => context.createHostObject({}))
        : context.createArrayBufferReference(new ArrayBuffer(mode === "wrong-size" ? 4 : 8));
      return {globals: {read: () => reference}};
    }});
    return createRealm({snapshot, extensions: [extension], grants: ["array-buffer:share"], hostInputIdentity: mode === "missing" ? undefined : {
      id: () => mode === "wrong-id" ? "different" : "buffer", resolve: () => mode === "not-owned" ? new ArrayBuffer(8) : reference
    }});
  };
  const first = make();
  try {
    expect(await first.evaluate("var buffer = read(); var view = new Uint8Array(buffer); return view.length;"))
      .toMatchObject({ok: true, returnValue: 8});
    const snapshot = JSON.parse(await dump(first));
    for (const mode of ["wrong-kind", "wrong-size", "missing", "not-owned", "wrong-id"]) {
      const restored = make(snapshot, mode);
      try {await expect(restored.evaluate("return view.length;")).rejects.toThrow(/buffer|reference|identity/i);}
      finally {await restored.close();}
    }
    for (const change of [{identity: ""}, {byteLength: -1}, {byteLength: 1.5}, {byteLength: Number.MAX_SAFE_INTEGER + 1}, {bytes: []}, {detached: true}, {detached: false}]) {
      const invalid = structuredClone(snapshot);
      const node = Object.values(invalid.heap).find((node: any) => node.kind === "arraybuffer" && node.identity) as any;
      Object.assign(node, change);
      const restored = make(invalid);
      try {await expect(restored.evaluate("return view.length;")).rejects.toThrow(/buffer|storage|snapshot/i);}
      finally {await restored.close();}
    }
  } finally {await first.close();}
});

it("keeps host-only live buffer roots and rejects duplicate buffer identities", async () => {
  let references: GuestReference[] = [];
  const buffers = [new ArrayBuffer(8), new ArrayBuffer(16)];
  const extension = defineExtension({manifest: {version: 1, name: "roots", capabilities: ["array-buffer:share"]}, setup(context) {
    references = buffers.map(buffer => context.createArrayBufferReference(buffer)); return {};
  }});
  const realm = createRealm({extensions: [extension], grants: ["array-buffer:share"], hostInputIdentity: {
    id: () => "duplicate", resolve: () => references[0]!
  }});
  try {
    expect(await realm.evaluate("return 1;")).toMatchObject({ok: true});
    await expect(dump(realm)).rejects.toThrow(/Duplicate.*identity/);
  } finally {await realm.close();}
});

it("preserves live storage in a budget-failure checkpoint without repeating completed reads", async () => {
  const source = 'var view = new Uint8Array(read()); view[0] = 7; for (let i = 0; i < 1000; i++) {} return view[0];';
  let reference!: GuestReference;
  let buffer = new ArrayBuffer(8);
  const read = vi.fn(() => reference);
  const extension = defineExtension({manifest: {version: 1, name: "budget", globals: ["read"], capabilities: ["array-buffer:share"]}, setup(context) {
    reference = context.createArrayBufferReference(buffer); return {globals: {read}};
  }});
  const options = {extensions: [extension], grants: ["array-buffer:share"], hostInputIdentity: {id: () => "buffer", resolve: () => reference}};
  const task = run(source, {...options, budget: new Budget({maxSteps: 1000})});
  await expect(task).rejects.toMatchObject({budget: "steps"});
  expect(read).toHaveBeenCalledOnce();
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  buffer = new ArrayBuffer(8); new Uint8Array(buffer)[0] = 9; read.mockClear();
  expect(await run(source, {...options, snapshot})).toMatchObject({ok: true, returnValue: 9});
  expect(read).not.toHaveBeenCalled();
});

it("uses the same live-buffer identity for scheduled checkpoints", async () => {
  let now = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  let native = new ArrayBuffer(8), reference!: GuestReference;
  const stored = Promise.withResolvers<RunSnapshot>(), finish = Promise.withResolvers<void>();
  const read = vi.fn(() => reference), mark = vi.fn(() => {now = 10;});
  const extension = defineExtension({manifest: {version: 1, name: "scheduled", globals: ["read"], capabilities: ["array-buffer:share"]}, setup(context) {
    reference = context.createArrayBufferReference(native); return {globals: {read}};
  }});
  const options = {extensions: [extension], grants: ["array-buffer:share"],
    hostInputIdentity: {id: () => "buffer", resolve: () => reference},
    bindings: {mark, wait: declareHostOperation(() => finish.promise, "re-issue")}};
  const source = "var view = new Uint8Array(read()); view[0] = 7; mark(); await wait(); return view[0];";
  const task = run(source, {...options, snapshotIntervalMs: 1, snapshotBackend: {
    async read() {return undefined;}, async write(snapshot) {stored.resolve(snapshot as RunSnapshot);}, async remove() {}
  }});
  try {
    const snapshot = await Promise.race([stored.promise, task.then(result => {throw new Error(JSON.stringify(result));})]);
    finish.resolve(); expect(await task).toMatchObject({ok: true, returnValue: 7});
    native = new ArrayBuffer(8); new Uint8Array(native)[0] = 9;
    expect(await run(source, {...options, snapshot})).toMatchObject({ok: true, returnValue: 9});
    expect(read).toHaveBeenCalledOnce(); expect(mark).toHaveBeenCalledOnce();
  } finally {finish.resolve(); await task.catch(() => undefined); clock.mockRestore();}
});

it("keeps the owning realm's identity when two realms share native storage", async () => {
  let native = new ArrayBuffer(8);
  const make = (name: string, snapshot?: RunSnapshot) => {
    let reference!: GuestReference;
    const extension = defineExtension({manifest: {version: 1, name, globals: ["read"], capabilities: ["array-buffer:share"]}, setup(context) {
      reference = context.createArrayBufferReference(native); return {globals: {read: () => reference}};
    }});
    return createRealm({snapshot, extensions: [extension], grants: ["array-buffer:share"], hostInputIdentity: {
      id: value => {expect(value).toBe(reference); return name;}, resolve: id => {expect(id).toBe(name); return reference;}
    }});
  };
  const left = make("left"), right = make("right");
  let leftSnapshot: RunSnapshot, rightSnapshot: RunSnapshot;
  try {
    expect(await left.evaluate("var view = new Uint8Array(read()); view[0] = 7; return 1;")).toMatchObject({ok: true});
    expect(await right.evaluate("var view = new Uint8Array(read()); return view[0];")).toMatchObject({returnValue: 7});
    leftSnapshot = JSON.parse(await dump(left)); rightSnapshot = JSON.parse(await dump(right));
  } finally {await left.close(); await right.close();}
  native = new ArrayBuffer(8); new Uint8Array(native)[0] = 9;
  const restoredLeft = make("left", leftSnapshot!), restoredRight = make("right", rightSnapshot!);
  try {
    expect(await restoredLeft.evaluate("return view[0];")).toMatchObject({returnValue: 9});
    expect(await restoredRight.evaluate("view[0] = 11; return view[0];")).toMatchObject({returnValue: 11});
    expect(await restoredLeft.evaluate("return view[0];")).toMatchObject({returnValue: 11});
  } finally {await restoredLeft.close(); await restoredRight.close();}
});

it("reconnects a buffer retained only by the host before its first guest read", async () => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 2; cycle++) {
    const native = new ArrayBuffer(8); new Uint8Array(native)[0] = cycle + 7;
    let reference!: GuestReference;
    const extension = defineExtension({manifest: {version: 1, name: "hidden", globals: ["read"], capabilities: ["array-buffer:share"]}, setup(context) {
      reference = context.createArrayBufferReference(native); return {globals: {read: () => reference}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["array-buffer:share"], hostInputIdentity: {id: () => "buffer", resolve: () => reference}});
    try {
      expect(await realm.evaluate(cycle === 0 ? "return 1;" : "return new Uint8Array(read())[0];"))
        .toMatchObject({ok: true, returnValue: cycle === 0 ? 1 : 8});
      snapshot = JSON.parse(await dump(realm));
      expect(Object.values(snapshot!.heap!).some((node: any) => node.kind === "arraybuffer" && node.identity === "buffer")).toBe(true);
    } finally {await realm.close();}
  }
});

it("rejects a resolver that collapses distinct saved buffers onto the same native storage", async () => {
  const make = (snapshot?: RunSnapshot, collapse = false) => {
    let references: GuestReference[] = [];
    const shared = new ArrayBuffer(8);
    const extension = defineExtension({manifest: {version: 1, name: "distinct", globals: ["buffers"], capabilities: ["array-buffer:share"]}, setup(context) {
      references = [context.createArrayBufferReference(shared), context.createArrayBufferReference(collapse ? shared : new ArrayBuffer(8))];
      return {globals: {buffers: references}};
    }});
    return createRealm({snapshot, extensions: [extension], grants: ["array-buffer:share"], hostInputIdentity: {
      id: value => String(references.indexOf(value as GuestReference)), resolve: id => references[Number(id)]!
    }});
  };
  const first = make();
  try {
    expect(await first.evaluate("var left = buffers[0]; var right = buffers[1]; return left !== right;"))
      .toMatchObject({ok: true, returnValue: true});
    const snapshot = JSON.parse(await dump(first));
    const distinct = make(snapshot);
    try {expect(await distinct.evaluate("return left !== right;")).toMatchObject({ok: true, returnValue: true});}
    finally {await distinct.close();}
    const restored = make(snapshot, true);
    try {await expect(restored.evaluate("return left !== right;")).rejects.toThrow(/distinct|identity|storage/i);}
    finally {await restored.close();}
  } finally {await first.close();}
});
