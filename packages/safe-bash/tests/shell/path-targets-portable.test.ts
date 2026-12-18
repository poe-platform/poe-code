import { removeFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { PathLookup, PathLookupBatch, pathTargets } from "../../src/shell/path-lookup.js";

test("PATH admission counts UTF-8 bytes without a Buffer global", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Buffer")!;
  Object.defineProperty(globalThis, "Buffer", { configurable: true, value: undefined });
  try {
    const signal = new AbortController().signal;
    const limits = { maxExpansionBytes: 5, maxExpansionFields: 4, maxPathComponents: 4 };
    const fail = (limit: string): never => { throw new Error(limit); };
    assert.deepEqual([...pathTargets("tool", "/é", limits, signal, fail)], ["/é/tool"]);
    assert.throws(() => [...pathTargets("tool", "/ééé", limits, signal, fail)], /maxExpansionBytes/);
    assert.deepEqual([...pathTargets("tool", "\ud800", limits, signal, fail)], ["\ud800/tool"]);
  } finally {
    Object.defineProperty(globalThis, "Buffer", descriptor);
  }
});

test("PATH cache accounting does not invoke Node byte counting", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/é", new Uint8Array());
  context.mock.method(Buffer, "byteLength", () => { throw new Error("Node byte counting unavailable"); });
  const lookup = new PathLookup();
  const signal = new AbortController().signal;
  assert.equal(await lookup.isFile(fs, "/é", signal), true);
  await removeFusePath(fs, "/é");
  assert.equal(await lookup.isFile(fs, "/é", signal), true);
  lookup.invalidateSync();
  assert.equal(await lookup.isFile(fs, "/é", signal), false);
});

test("cached PATH admission preserves limits, empty fields and changed values", async () => {
  const controller = new AbortController();
  const batch = new PathLookupBatch(new PathLookup(), createMemoryFuseFileSystem(), controller.signal);
  const limits = { maxExpansionBytes: 12, maxExpansionFields: 4, maxPathComponents: 4 };
  const fail = (limit: string): never => { throw new Error(limit); };
  const targets = (path: string | undefined, overrides = {}, name = "tool") =>
    pathTargets(name, path, { ...limits, ...overrides }, controller.signal, fail, batch);
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.deepEqual([...targets(":/é::")], ["./tool", "/é/tool", "./tool", "./tool"]);
      assert.equal(targets(":/é::", { maxPathComponents: 1 }).next().value, "./tool");
      assert.throws(() => [...targets(":/é::", { maxPathComponents: 1 })], /maxPathComponents/);
      assert.throws(() => targets(":/é::", { maxExpansionFields: 3 }).next(), /maxExpansionFields/);
      assert.throws(() => targets(":/é::", { maxExpansionBytes: 5 }).next(), /maxExpansionBytes/);
    }
    assert.throws(() => targets("/bin::::").next(), /maxExpansionFields/);
    assert.throws(() => targets("/éééééé").next(), /maxExpansionBytes/);
    assert.deepEqual([...targets("")], ["./tool"]);
    assert.deepEqual([...targets(undefined)], ["tool"]);
    // A direct operand checks PATH bytes but does not admit its fields.
    assert.deepEqual([...targets(":/é::", { maxExpansionFields: 1, maxPathComponents: 0 }, "/tool")], ["/tool"]);
    assert.throws(() => targets(":/é::", { maxExpansionFields: 3 }).next(), /maxExpansionFields/);
    assert.throws(() => targets("/éééééé", {}, "/tool").next(), /maxExpansionBytes/);
    assert.deepEqual([...targets("/bin")], ["/bin/tool"]);
    const reason = new Error("cancel cached PATH");
    controller.abort(reason);
    assert.throws(() => targets("/bin").next(), error => error === reason);
  } finally { await batch.close(); }
});
