import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(fs: CommandContext["fs"], args: string[], options: Partial<CommandContext> = {}) {
  const chunks: Uint8Array[] = [];
  let stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write(bytes) { assert.ok(bytes.length <= 4096); chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...options,
  });
  return { ...result, stdout: Buffer.concat(chunks), stderr };
}

// GNU findutils 4.9.0 Location Directives: %l is empty for followed links;
// %Y follows the target, with N for missing targets and L for loops.
for (const follow of ["-P", "-H", "-L"]) for (const nested of [false, true]) {
  test(`find printf link fields under ${follow} for ${nested ? "children" : "roots"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/tree");
    await writeFuseFile(fs, "/file", new Uint8Array());
    await symlinkFusePath(fs, "../file", "/tree/link");
    await symlinkFusePath(fs, "../missing", "/tree/missing");
    await symlinkFusePath(fs, "../file/child", "/tree/non-dir");
    const follows = follow === "-L" || follow === "-H" && !nested;
    const roots = nested ? ["/tree", "-mindepth", "1", "-maxdepth", "1"] : ["/tree/link", "/tree/missing", "/tree/non-dir"];
    const result = await run(fs, [follow, ...roots, "-printf", "%f:%l:%y:%Y\\n"]);
    assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: Buffer.from(
      `link:${follows ? ":f" : "../file:l"}:f\nmissing:../missing:l:N\nnon-dir:../file/child:l:N\n`) });
    assert.deepEqual(await run(fs, [follow, "/file", "-printf", "%l:%y:%Y"]),
      { exitCode: 0, stderr: "", stdout: Buffer.from(":f:f") });
  });
}

test("find printf reports loop and inaccessible target types without host paths", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await symlinkFusePath(fs, "loop", "/loop");
  await symlinkFusePath(fs, "denied", "/link");
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    if (new TextDecoder().decode(args[1]) === "denied") throw new FsError("EACCES", { path: "/host/private/secret" });
    return lookup(...args);
  });
  assert.deepEqual(await run(fs, ["/loop", "-printf", "%l:%Y"]),
    { exitCode: 0, stderr: "", stdout: Buffer.from("loop:L") });
  const denied = await run(fs, ["/link", "-printf", "%l:%Y"]);
  assert.equal(denied.stdout.toString(), "denied:?");
  assert.equal(denied.exitCode, 1);
  assert.ok(denied.stderr.includes("EACCES"));
  assert.ok(!denied.stderr.includes("/host/private"));
});

for (const outcome of ["success", "memory", "read", "cancel", "budget", "output"] as const) {
  test(`find printf releases link storage after ${outcome}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await symlinkFusePath(fs, "x".repeat(9000), "/link");
    const target = new Uint8Array(9000).fill(255);
    const reason = new FsError("EPIPE");
    const controller = new AbortController();
    let live = 0, acquired = 0, forgotten = 0, reads = 0;
    const lookup = fs.lookup.bind(fs), forget = fs.forget.bind(fs);
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => { const value = await lookup(...args); acquired++; return value; });
    t.mock.method(fs, "forget", async (...args: Parameters<typeof forget>) => { forgotten += Number(args[1]); await forget(...args); });
    t.mock.method(fs, "readlink", async () => {
      reads++;
      assert.ok(live >= target.length);
      if (outcome === "read") throw reason;
      if (outcome === "cancel") controller.abort(reason);
      return target;
    });
    const promise = run(fs, ["/link", "-printf", "%l"], {
      signal: controller.signal,
      checkBudget() { if (outcome === "budget" && reads) throw reason; },
      memoryBudget: { reserve(bytes) {
        if (outcome === "memory" && acquired) throw reason;
        live += bytes;
        return () => { live -= bytes; };
      } },
      ...(outcome === "output" ? { stdout: { async write() { throw reason; } } } : {}),
    });
    if (outcome === "success") assert.deepEqual(await promise, { exitCode: 0, stdout: Buffer.from(target), stderr: "" });
    else if (outcome === "read" || outcome === "output") assert.equal((await promise).exitCode, 141);
    else await assert.rejects(promise, error => error === reason);
    assert.equal(live, 0);
    assert.equal(forgotten, acquired);
    assert.equal(reads, outcome === "memory" ? 0 : 1);
  });
}

test("find printf applies byte precision and alignment to link fields", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/target", new Uint8Array());
  await symlinkFusePath(fs, "target", "/link");
  assert.deepEqual(await run(fs, ["/link", "-printf", "[%8.3l][%-8.3l][%3Y][%.0Y]"]),
    { exitCode: 0, stderr: "", stdout: Buffer.from("[     tar][tar     ][  f][]") });
  assert.deepEqual(await run(fs, ["/target", "-printf", "[%3l][%-3l]"]),
    { exitCode: 0, stderr: "", stdout: Buffer.from("[   ][   ]") });
});

for (const outcome of ["cancel", "budget", "short circuit"] as const) {
  test(`find printf target lookup preserves ${outcome}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/target", new Uint8Array());
    await symlinkFusePath(fs, "target", "/link");
    const controller = new AbortController();
    const reason = new FsError("EACCES");
    let targets = 0, acquired = 0, forgotten = 0, live = 0;
    const lookup = fs.lookup.bind(fs), forget = fs.forget.bind(fs);
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      if (new TextDecoder().decode(args[1]) === "target") targets++;
      const result = await lookup(...args);
      acquired++;
      if (targets && outcome === "cancel") controller.abort(reason);
      return result;
    });
    t.mock.method(fs, "forget", async (...args: Parameters<typeof forget>) => { forgotten += Number(args[1]); await forget(...args); });
    const promise = run(fs, ["/link", ...(outcome === "short circuit" ? ["-false"] : []), "-printf", "%Y"], {
      signal: controller.signal,
      checkBudget() { if (targets && outcome === "budget") throw reason; },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    });
    if (outcome === "short circuit") {
      assert.deepEqual(await promise, { exitCode: 0, stderr: "", stdout: Buffer.alloc(0) });
      assert.equal(targets, 0);
    } else await assert.rejects(promise, error => error === reason);
    assert.equal(live, 0);
    assert.equal(forgotten, acquired);
  });
}

test("find printf link read errors only identify the virtual entry", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await symlinkFusePath(fs, "target", "/link");
  t.mock.method(fs, "readlink", async () => { throw new FsError("EACCES", { path: "/host/private/link" }); });
  const result = await run(fs, ["/link", "-printf", "%l"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout.length, 0);
  assert.ok(result.stderr.includes("EACCES"));
  assert.ok(!result.stderr.includes("/host/private"), result.stderr);
});

test("find printf retains inherited virtual filesystem context", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/target", new Uint8Array());
  await symlinkFusePath(fs, "target", "/work/link");
  let stdout = "", stderr = "";
  const context: CommandContext = Object.assign(Object.create({ fs, cwd: "/work", env: {} }), {
    command: "find", args: ["link", "-printf", "%l:%Y"],
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal((await createFindCommand().execute(context)).exitCode, 0, stderr);
  assert.equal(stdout, "target:f");
  assert.equal(stderr, "");
});
