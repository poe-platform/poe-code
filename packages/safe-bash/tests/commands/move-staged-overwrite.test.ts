import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, removeFusePath, renameFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/shell.js";
import { FsError, type CommandContext, type InvocationCleanup } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../src/fs/mount/index.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { run } from "./helpers.js";

const bytes = (text: string) => new TextEncoder().encode(text);
const operands = ["/source/input/a", "/destination/output/a"];

async function fixture(shared = false, data = bytes("source")) {
  const source = createMemoryFuseFileSystem(), destination = shared ? source : createMemoryFuseFileSystem();
  await mkdirFusePath(source, "/input");
  await writeFuseFile(source, "/input/a", data);
  await setattrFusePath(source, "/input/a", { mode: 0o640 });
  await setattrFusePath(source, "/input/a", { atimeNs: 1234000000n, mtimeNs: 5678000000n });
  await mkdirFusePath(destination, "/output");
  await writeFuseFile(destination, "/output/a", bytes("previous"));
  const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/source",core:source,readOnly:false},{path:"/destination",core:destination,readOnly:false}]);
  return { source, destination, fs, core: fs };
}

for (const shared of [false, true]) for (const shape of ["absolute", "relative", "chain"] as const) {
  test(`cross-device mv replaces through a symlink destination parent, shared=${shared}, shape=${shape}`, async () => {
    const { source, destination, fs } = await fixture(shared);
    if (shape === "chain") { await mkdirFusePath(destination, "/links"); await symlinkFusePath(destination, "../output", "/links/via"); }
    const link = shape === "absolute" ? "/output" : shape === "relative" ? "output" : "links/via";
    await symlinkFusePath(destination, link, "/alias");
    const result = await run("mv", [operands[0]!, "/destination/alias/a"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(destination, "/output/a"), bytes("source"));
    assert.equal(await readlinkFusePath(destination, "/alias"), link);
    assert.equal((await statFusePath(destination, "/output/a")).mode! & 0o7777, 0o640);
    assert.equal((await statFusePath(destination, "/output/a")).mtimeNs, 5678000000n);
    await assert.rejects(statFusePath(source, "/input/a", {followFinal:false}), { code: "ENOENT" });
    assert.deepEqual((await readFuseDirectory(destination, "/output")).map(entry => Buffer.from(entry.name).toString()), ["a"]);
  });
}

for (const race of ["retarget", "recreate", "intermediate", "permission", "ancestor", "capture"] as const) {
  test(`cross-device mv preserves both sides after symlink resolution ${race}`, async () => {
    const { source, destination, fs, core } = await fixture();
    await mkdirFusePath(destination, "/links");
    await symlinkFusePath(destination, "../output", "/links/via");
    await symlinkFusePath(destination, "links/via", "/alias");
    await mkdirFusePath(destination, "/other");
    await writeFuseFile(destination, "/other/a", bytes("competitor"));
    const publish = core.publish!.bind(core);
    let mutations = 0;
    core.publish = async (...args) => {
      mutations++;
      if (race === "permission") await setattrFusePath(destination, "/links", {mode:0o600});
      else if (race === "ancestor") {
        await renameFusePath(destination, "/output", "/held"); await mkdirFusePath(destination, "/output");
        await writeFuseFile(destination, "/output/a", bytes("replacement"));
      } else {
        const path = race === "intermediate" ? "/links/via" : "/alias";
        await removeFusePath(destination, path);
        await symlinkFusePath(destination, race === "retarget" ? "other" : race === "intermediate" ? "../other" : "links/via", path);
      }
      return publish(...args);
    };
    const result = await run("mv", [operands[0]!, "/destination/alias/a"], { fs });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.match(result.stderr, race === "permission" ? /EACCES/u : /EAGAIN/u);
    assert.equal(mutations, 1);
    assert.deepEqual(await readFuseFile(source, "/input/a"), bytes("source"));
    assert.deepEqual(await readFuseFile(destination, race === "ancestor" ? "/held/a" : "/output/a"), bytes("previous"));
    assert.deepEqual(await readFuseFile(destination, "/other/a"), bytes("competitor"));
  });
}

for (const shared of [false, true]) for (const length of [0, 150_001]) test(`cross-device mv publishes an existing file with metadata, shared=${shared}, bytes=${length}`, async () => {
  const data = Uint8Array.from({ length }, (_, i) => i % 251);
  const { source, destination, fs } = await fixture(shared, data);
  const result = await run("mv", operands, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseFile(destination, "/output/a"), data);
  const stat = await statFusePath(destination, "/output/a");
  assert.equal(stat.mode! & 0o7777, 0o640); assert.equal(stat.mtimeNs, 5678000000n);
  await assert.rejects(statFusePath(source, "/input/a", {followFinal:false}), { code: "ENOENT" });
});

for (const shared of [false, true]) test(`cross-device mv replaces a distinct hardlinked target, shared=${shared}`, async () => {
  const { source, destination, fs } = await fixture(shared);
  await linkFusePath(destination, "/output/a", "/held");
  const result = await run("mv", operands, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseFile(destination, "/held"), bytes("previous"));
  assert.deepEqual(await readFuseFile(destination, "/output/a"), bytes("source"));
  await assert.rejects(statFusePath(source, "/input/a"), { code: "ENOENT" });
});

for (const race of ["destination", "ancestor"] as const) test(`cross-device mv preserves replacements after ${race} changes at publication`, async () => {
  const { source, destination, fs, core } = await fixture();
  const publish = core.publish!.bind(core);
  core.publish = async (...args) => {
    if (race === "ancestor") { await renameFusePath(destination, "/output", "/held"); await mkdirFusePath(destination, "/output"); }
    else await renameFusePath(destination, "/output/a", "/original");
    await writeFuseFile(destination, "/output/a", bytes("competitor"));
    return publish(...args);
  };
  const result = await run("mv", operands, { fs });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.deepEqual(await readFuseFile(source, "/input/a"), bytes("source"));
  assert.deepEqual(await readFuseFile(destination, "/output/a"), bytes("competitor"));
  assert.deepEqual(await readFuseFile(destination, race === "ancestor" ? "/held/a" : "/original"), bytes("previous"));
});

test("cross-device mv rejects same-size source mutation during retained reads before publication", async () => {
  const { source, destination, fs, core } = await fixture();
  const read = core.read.bind(core), release = core.release.bind(core);
  let reads = 0, closes = 0;
  core.read = async (...args) => { const data = await read(...args); if (++reads === 1) await writeFuseFile(source, "/input/a", bytes("change")); return data; };
  core.release = async (...args) => { closes++; await release(...args); };
  const result = await run("mv", operands, { fs });
  assert.equal(result.exitCode, 1, result.stderr); assert.ok(reads > 0); assert.equal(closes, 1);
  assert.deepEqual(await readFuseFile(source, "/input/a"), bytes("change"));
  assert.deepEqual(await readFuseFile(destination, "/output/a"), bytes("previous"));
});

for (const point of ["acquire", "read", "publish", "committed"] as const) test(`cross-device mv drains retained resources on cancellation at ${point}`, async () => {
  const { source, destination, fs, core } = await fixture();
  const caller = new AbortController(), reason = new Error(`cancel at ${point}`);
  const open = core.open.bind(core), read = core.read.bind(core), release = core.release.bind(core), publish = core.publish!.bind(core);
  let closes = 0;
  core.open = async (...args) => { const reader = await open(...args); if (point === "acquire") caller.abort(reason); return reader; };
  core.read = async (...args) => { const chunk = await read(...args); if (point === "read") caller.abort(reason); return chunk; };
  core.release = async (...args) => { closes++; return release(...args); };
  core.publish = async (...args) => {
    if (point === "publish") caller.abort(reason);
    const result = await publish(...args);
    if (point === "committed") caller.abort(reason);
    return result;
  };
  await assert.rejects(run("mv", operands, { fs, signal: caller.signal }), error => error === reason);
  assert.equal(closes, 1);
  assert.deepEqual(await readFuseFile(source, "/input/a"), bytes("source"));
  assert.deepEqual(await readFuseFile(destination, "/output/a"), bytes(point === "committed" ? "source" : "previous"));
  assert.deepEqual((await readFuseDirectory(destination, "/output")).map(entry => Buffer.from(entry.name).toString()), ["a"]);
});

test("cross-device mv uses conditional publication without ordinary destination writes", async () => {
  const { source, destination, fs, core } = await fixture();
  delete core.create; delete core.write;
  const result = await run("mv", operands, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  await assert.rejects(statFusePath(source, "/input/a"), { code: "ENOENT" });
  assert.deepEqual(await readFuseFile(destination, "/output/a"), bytes("source"));
});

test("cross-device mv refuses an over-budget source before reading or publication", async () => {
  const { source, destination, core } = await fixture();
  let reads = 0, closes = 0;
  const release = core.release.bind(core);
  core.read = async () => { reads++; assert.fail("over-budget source read"); };
  core.release = async (...args) => { closes++; return release(...args); };
  const shell = new Shell({ fs: core, limits: { maxInputBytes: 5 } }).register(filesystemCommands().find(command => command.name === "mv")!);
  try {
    await assert.rejects(shell.exec(`mv ${operands.join(" ")}`), { name: "ShellLimitError", limit: "maxInputBytes" });
    assert.equal(reads, 0); assert.equal(closes, 1);
    assert.deepEqual(await readFuseFile(source, "/input/a"), bytes("source"));
    assert.deepEqual(await readFuseFile(destination, "/output/a"), bytes("previous"));
  } finally { await shell.dispose(); }
});

for (const point of ["acquire", "publish"] as const) test(`cross-device mv closes admission when cleanup reenters ${point} without cancellation`, async () => {
  const { source, destination, core } = await fixture();
  let cleanup: InvocationCleanup | undefined, cleanupWork: ReturnType<InvocationCleanup> = undefined, closes = 0;
  const open = core.open.bind(core), publish = core.publish!.bind(core), release = core.release.bind(core);
  core.open = async (...args) => { if (point === "acquire") { assert.ok(cleanup); cleanupWork = cleanup(); } return open(...args); };
  core.publish = async (...args) => { if (point === "publish") { assert.ok(cleanup); cleanupWork = cleanup(); } return publish(...args); };
  core.release = async (...args) => { closes++; return release(...args); };
  const shell = new Shell({ fs: core }).register(filesystemCommands().find(command => command.name === "mv")!);
  shell.register({ name: "driver", execute(context: CommandContext) {
    return shell.commands.get("mv")!.execute({ ...context, command: "mv", args: operands,
      registerCleanup(close) { cleanup = close; context.registerCleanup!(close); },
    });
  } });
  try {
    const result = await shell.exec("driver");
    assert.equal(result.exitCode, 1, result.stderr); await cleanupWork; assert.equal(closes, 1);
    assert.deepEqual(await readFuseFile(source, "/input/a"), bytes("source"));
    assert.deepEqual(await readFuseFile(destination, "/output/a"), bytes("previous"));
  } finally { await shell.dispose(); }
});

test("cross-device mv closes its reader when publication throws synchronously", async () => {
  const { source, destination, fs, core } = await fixture();
  let closes = 0; const release = core.release.bind(core);
  core.publish = () => { throw new FsError("EACCES"); };
  core.release = async (...args) => { closes++; return release(...args); };
  const result = await run("mv", operands, { fs });
  assert.equal(result.exitCode, 1); assert.equal(closes, 1);
  assert.deepEqual(await readFuseFile(source, "/input/a"), bytes("source"));
  assert.deepEqual(await readFuseFile(destination, "/output/a"), bytes("previous"));
});

test("cross-device mv cancellation drains the admitted read before closing its reader", async () => {
  const { source, destination, fs, core } = await fixture();
  const caller = new AbortController(), reason = new Error("cancel pending read");
  let settle!: () => void, started!: () => void;
  const pending = new Promise<void>(resolve => { settle = resolve; });
  const ready = new Promise<void>(resolve => { started = resolve; });
  const events: string[] = [], read = core.read.bind(core), release = core.release.bind(core);
  core.read = async (...args) => { started(); await pending; events.push("read settled"); return read(...args); };
  core.release = async (...args) => { events.push("close"); return release(...args); };
  const execution = run("mv", operands, { fs, signal: caller.signal });
  const outcome = assert.rejects(execution, error => error === reason);
  try { await ready; caller.abort(reason); await new Promise<void>(resolve => setImmediate(resolve)); assert.deepEqual(events, []); }
  finally { settle(); await outcome; }
  assert.deepEqual(events, ["read settled", "close"]);
  assert.deepEqual(await readFuseFile(source, "/input/a"), bytes("source"));
  assert.deepEqual(await readFuseFile(destination, "/output/a"), bytes("previous"));
});

for (const removed of [false, true]) test(`cross-device mv never exposes a staging pathname, removed=${removed}`, async () => {
  const { source, destination, fs, core } = await fixture();
  await renameFusePath(destination, "/output/a", "/output/.mv-1");
  const publish = core.publish!.bind(core);
  core.publish = async (...args) => {
    if (removed) await removeFusePath(destination, "/output/.mv-1");
    const stream = args[2];
    args[2] = { async *[Symbol.asyncIterator]() {
      for await (const chunk of stream) {
        assert.deepEqual((await readFuseDirectory(destination, "/output")).map(entry => Buffer.from(entry.name).toString()), removed ? [] : [".mv-1"]);
        yield chunk;
      }
    } };
    return publish(...args);
  };
  const result = await run("mv", [operands[0]!, "/destination/output/.mv-1"], { fs });
  assert.equal(result.exitCode, removed ? 1 : 0, result.stderr);
  if (removed) assert.deepEqual(await readFuseFile(source, "/input/a"), bytes("source"));
  else assert.deepEqual(await readFuseFile(destination, "/output/.mv-1"), bytes("source"));
});

for (const race of ["source-ancestor", "source-content"] as const) test(`cross-device mv preserves source changes during publication: ${race}`, async () => {
  const { source, destination, fs, core } = await fixture();
  const publish = core.publish!.bind(core);
  core.publish = async (...args) => {
    if (race === "source-ancestor") { await renameFusePath(source, "/input", "/held"); await mkdirFusePath(source, "/input"); }
    await writeFuseFile(source, "/input/a", bytes("change"));
    return publish(...args);
  };
  const result = await run("mv", operands, { fs });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.deepEqual(await readFuseFile(source, "/input/a"), bytes("change"));
  assert.deepEqual(await readFuseFile(destination, "/output/a"), bytes("previous"));
  if (race === "source-ancestor") assert.deepEqual(await readFuseFile(source, "/held/a"), bytes("source"));
});

for (const newer of [false, true]) test(`cross-device mv -u rechecks the destination after EXDEV, newer=${newer}`, async () => {
  const { source, destination, fs, core } = await fixture();
  await setattrFusePath(destination, "/output/a", {atimeNs:BigInt(1)*1000000n,mtimeNs:BigInt(1)*1000000n});
  let renames = 0;
  core.rename = async () => {
    renames++; await writeFuseFile(destination, "/output/a", bytes("competitor"));
    await setattrFusePath(destination, "/output/a", {atimeNs:BigInt(1)*1000000n,mtimeNs:BigInt(newer ? 9999 : 2)*1000000n}); throw new FsError("EXDEV");
  };
  const result = await run("mv", ["-uv", ...operands], { fs });
  assert.equal(result.exitCode, 0, result.stderr); assert.equal(renames, 1);
  assert.deepEqual(await readFuseFile(destination, "/output/a"), bytes(newer ? "competitor" : "source"));
  if (newer) { assert.equal(result.stdout, ""); assert.deepEqual(await readFuseFile(source, "/input/a"), bytes("source")); }
  else await assert.rejects(statFusePath(source, "/input/a"), { code: "ENOENT" });
});
