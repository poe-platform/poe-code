import {expect, it, vi} from "vitest";
import {createRealm, declareHostOperation, defineExtension, dump, run, type GuestReference, type RunSnapshot} from "./index.js";

vi.mock("#safe-js-platform", async () => {
  const native = await vi.importActual<typeof import("./platform/node.js")>("#safe-js-platform");
  const {StackContext} = await import("./platform/context.js");
  return {...native, AsyncLocalStorage: StackContext};
});

it.each([false, true])("captures live storage at a requested checkpoint with stack-scoped context (shared=%s)", async shared => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const native = shared ? new SharedArrayBuffer(4) : new ArrayBuffer(4);
    new Uint8Array(native)[0] = cycle + 10;
    let reference!: GuestReference;
    const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
    const read = vi.fn(() => reference);
    const extension = defineExtension({manifest: {version: 1, name: "scheduled", globals: ["read"], capabilities: ["array-buffer:share"]}, setup(context) {
      reference = context.createArrayBufferReference(native); return {globals: {read}};
    }});
    const task = run("var view = new Uint8Array(read()); await wait(); return view[0];", {
      snapshot, extensions: [extension], grants: ["array-buffer:share"],
      bindings: {wait: declareHostOperation(() => {entered.resolve(); return finish.promise;}, "re-issue")},
      hostInputIdentity: {id: () => "buffer", resolve: () => reference}
    });
    try {
      await Promise.race([entered.promise, task]);
      expect(read).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
      snapshot = JSON.parse(await dump(task));
    }
    finally {finish.resolve();}
    expect(await task).toMatchObject({ok: true, returnValue: cycle + 10});
    expect(read).toHaveBeenCalledTimes(cycle === 0 ? 1 : 0);
  }
});

it.each([false, true])("retains live buffer recovery authority with stack-scoped context (shared=%s)", async shared => {
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const native = shared ? new SharedArrayBuffer(4) : new ArrayBuffer(4);
    new Uint8Array(native)[0] = cycle + 10;
    let reference!: GuestReference;
    const extension = defineExtension({manifest: {version: 1, name: "portable", globals: ["read"], capabilities: ["array-buffer:share"]}, setup(context) {
      reference = context.createArrayBufferReference(native); return {globals: {read: () => reference}};
    }});
    const realm = createRealm({snapshot, extensions: [extension], grants: ["array-buffer:share"],
      hostInputIdentity: {id: () => "buffer", resolve: () => reference}});
    try {
      expect(await realm.evaluate(cycle === 0 ? "var view = new Uint8Array(read()); return view[0];" : "return view[0];"))
        .toMatchObject({ok: true, returnValue: cycle + 10});
      snapshot = JSON.parse(await dump(realm));
    } finally {await realm.close();}
  }
});
