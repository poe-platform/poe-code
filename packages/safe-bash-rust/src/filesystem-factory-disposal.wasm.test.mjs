import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { RustWasmBash } from "./index.js";

for (const provided of [false, true]) {
  for (const operation of ["register", "create"]) {
    test(`filesystem ${operation} refuses admission as disposal begins (${provided ? "provided" : "native"} filesystem)`, async () => {
      const fs = createMemoryFuseFileSystem();
      const shell = new RustWasmBash({forceNative: true, ...(provided ? {fs, deviceView: "provided", cwd: "/"} : {})});
      let calls = 0;
      const factory = () => { calls++; return fs; };
      shell.registerFileSystem("mem", factory);
      const disposal = shell.dispose();
      try {
        if (operation === "register") assert.throws(() => shell.registerFileSystem("late", factory), /Shell is disposed/);
        else await assert.rejects(shell.createFileSystem("mem"), /Shell is disposed/);
        assert.equal(calls, 0);
      } finally { await disposal; await fs.destroy(); }
    });
  }
}

test("completed filesystem hosts cannot borrow an active setup's disposal admission", {timeout: 2000}, async () => {
  const shell = new RustWasmBash({forceNative: true});
  const fs = shell.fs;
  const entered = Promise.withResolvers(), held = Promise.withResolvers();
  const events = [];
  let saved;
  shell.use({name: "completed", setup(host) {
    saved = host;
    host.registerFileSystem("mem", () => fs);
  }, dispose() { events.push("completed:dispose"); }});
  try {
    assert.equal(await shell.createFileSystem("mem"), fs);
    saved.registerFileSystem("before", () => fs);
    assert.equal(await shell.createFileSystem("before"), fs);
    shell.use({name: "active", async setup(host) {
      entered.resolve();
      await held.promise;
      host.registerFileSystem("active", () => fs);
      events.push("active:registered");
    }, dispose() { events.push("active:dispose"); }});
    await entered.promise;
    const disposal = shell.dispose();
    try {
      assert.throws(() => saved.registerFileSystem("late", () => fs), /Shell is disposed/);
      assert.throws(() => shell.registerFileSystem("external", () => fs), /Shell is disposed/);
      await assert.rejects(shell.createFileSystem("mem"), /Shell is disposed/);
      assert.deepEqual(events, []);
    } finally { held.resolve(); await disposal; }
    assert.deepEqual(events, ["active:registered", "active:dispose", "completed:dispose"]);
    assert.throws(() => saved.registerFileSystem("after", () => fs), /Shell is disposed/);
  } finally { held.resolve(); await shell.dispose(); }
});

test("queued filesystem setup can finish registration after immediate disposal", async () => {
  const shell = new RustWasmBash({forceNative: true});
  const fs = shell.fs;
  const events = [];
  let saved;
  shell.use({name: "queued", async setup(host) {
    saved = host;
    await Promise.resolve();
    host.registerFileSystem("queued", () => fs);
    events.push("registered");
  }, dispose() { events.push("disposed"); }});
  await shell.dispose();
  assert.deepEqual(events, ["registered", "disposed"]);
  assert.throws(() => saved.registerFileSystem("late", () => fs), /Shell is disposed/);
});

test("disposal leaves already-admitted asynchronous filesystem factories to settle", async () => {
  const shell = new RustWasmBash({forceNative: true});
  const fs = createMemoryFuseFileSystem();
  const held = Promise.withResolvers();
  let calls = 0;
  shell.registerFileSystem("mem", async () => { calls++; await held.promise; return fs; });
  const creation = shell.createFileSystem("mem");
  try {
    assert.equal(calls, 1);
    await shell.dispose();
    held.resolve();
    assert.equal(await creation, fs);
  } finally { held.resolve(); await creation; await shell.dispose(); await fs.destroy(); }
});
