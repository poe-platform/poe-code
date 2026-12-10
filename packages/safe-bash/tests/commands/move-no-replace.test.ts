import { readFuseFile, removeFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { Shell, agentCommands, createMountFuseFileSystem, FsError } from "../../src/index.js";
import { run } from "./helpers.js";
import { evaluateCommandSupport } from "../../src/contracts/command-requirements.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";

function inject(base: FuseFileSystem, methods: Partial<FuseFileSystem>): FuseFileSystem {
  return new Proxy(base, { get(target, key) {
    const owner = key in methods ? methods : target;
    const value: unknown = Reflect.get(owner, key);
    return typeof value === "function" ? value.bind(owner) : value;
  } });
}

test("mv declares rename and leaves per-mount no-replace support unknown", () => {
  const command = filesystemCommands().find(command => command.name === "mv")!;
  const fs = createMemoryFuseFileSystem();
  assert.equal(evaluateCommandSupport(command, fs).modes.find(mode => mode.id === "no-replace")?.status, "unknown");
  const restricted = new Proxy(fs, { get(target, key) { return key === "rename" ? undefined : Reflect.get(target, key); } });
  assert.equal(evaluateCommandSupport(command, restricted).modes.find(mode => mode.id === "no-replace")?.status, "unsupported");
});

test("public mv -n preserves a destination published after its final lookup", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/source", Buffer.from("source"));
  const fs = backing;
  const injected = inject(fs, { async rename(parent, name, newParent, newName, options) {
    assert.equal(options?.noReplace, true);
    await writeFuseFile(backing, "/target", Buffer.from("concurrent destination"));
    await fs.rename!(parent, name, newParent, newName, options);
  } });
  const shell = new Shell({ fs: injected }).use(agentCommands());
  try {
    const result = await shell.exec("mv -nv /source /target");
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.from(await readFuseFile(backing, "/target")).toString(), "concurrent destination");
    assert.equal(Buffer.from(await readFuseFile(backing, "/source")).toString(), "source");
    assert.equal(result.stdout, "");
  } finally { await shell.dispose(); }
});

for (const absent of [true, false]) test(`mv -n refuses unsupported native rename: absent=${absent}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/source", Buffer.from("source"));
  let renames = 0;
  const fs = new Proxy(backing, { get(target, key) {
    if (key === "rename") return absent ? undefined : async () => { renames++; throw new FsError("ENOTSUP"); };
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await run("mv", ["-n", "/source", "/target"], { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTSUP/u);
  assert.equal(renames, absent ? 0 : 1);
  assert.equal(Buffer.from(await readFuseFile(backing, "/source")).toString(), "source");
  await assert.rejects(statFusePath(backing, "/target"), { code: "ENOENT" });
});

test("mv -n propagates intent and signal and refuses cross-device publication", async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(backing, "/source", Buffer.from("source"));
  let copies = 0;
  let received: Parameters<NonNullable<FuseFileSystem["rename"]>>[4];
  const fs = inject(backing, {
    async rename(_parent, _name, _newParent, _newName, options) { received = options; throw new FsError("EXDEV"); },
    async publish() { copies++; assert.fail("no-replace cannot fall back to publication"); },
  });
  const result = await run("mv", ["-n", "/source", "/target"], { fs, signal: controller.signal });
  assert.equal(result.exitCode, 1);
  assert.equal(received?.noReplace, true);
  assert.equal(received?.signal, controller.signal);
  assert.equal(copies, 0);
  assert.equal(Buffer.from(await readFuseFile(backing, "/source")).toString(), "source");
  await assert.rejects(statFusePath(backing, "/target"), { code: "ENOENT" });
});

test("mv -n does not swallow EEXIST-shaped cancellation", async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new FsError("EEXIST");
  await writeFuseFile(backing, "/source", Buffer.from("source"));
  const fs = inject(backing, { async rename() { controller.abort(reason); throw reason; } });
  await assert.rejects(run("mv", ["-n", "/source", "/target"], { fs, signal: controller.signal }), error => error === reason);
  assert.equal(Buffer.from(await readFuseFile(backing, "/source")).toString(), "source");
});

test("mv -n admits the selected mount and moves to an absent destination", async () => {
  const base = createMemoryFuseFileSystem();
  await writeFuseFile(base, "/source", Buffer.from("source"));
  const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/data",core:base,readOnly:false}]);
  const result = await run("mv", ["-n", "/data/source", "/data/target"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await readFuseFile(base, "/target")).toString(), "source");
  await assert.rejects(statFusePath(base, "/source"), { code: "ENOENT" });
});

test("mv -n preserves source when an observed destination disappears", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/source", Buffer.from("source"));
  await writeFuseFile(backing, "/target", Buffer.from("target"));
  const native = backing;
  let removed = false, renames = 0;
  const fs = inject(native, {
    async lookup(parent, name, options) {
      const entry = await native.lookup(parent, name, options);
      if (!removed && Buffer.from(name).toString() === "target") { removed = true; await removeFusePath(backing, "/target"); }
      return entry;
    },
    async rename() { renames++; throw new FsError("ENOTSUP"); },
  });
  const result = await run("mv", ["-n", "/source", "/target"], { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTSUP/u);
  assert.equal(renames, 1);
  assert.equal(Buffer.from(await readFuseFile(backing, "/source")).toString(), "source");
});

test("mv -n respects selected mounted provider refusal", async () => {
  const base = createMemoryFuseFileSystem();
  await writeFuseFile(base, "/source", Buffer.from("source"));
  let renames = 0;
  base.rename = async () => { renames++; throw new FsError("ENOTSUP"); };
  const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/data",core:base,readOnly:false}]);
  const result = await run("mv", ["-n", "/data/source", "/data/target"], { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTSUP/u);
  assert.equal(renames, 1);
  assert.equal(Buffer.from(await readFuseFile(base, "/source")).toString(), "source");
});
