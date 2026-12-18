import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(fs: CommandContext["fs"], args: string[], overrides: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...overrides,
  });
  return { ...result, stdout, stderr };
}

for (const followed of [false, true]) {
  test(`find stat debug reports virtual metadata requests: followed=${followed}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/a", new Uint8Array());
    await symlinkFusePath(fs, "/a", "/link");
    const lookup = t.mock.method(fs, "lookup");
    const forget = t.mock.method(fs, "forget");
    const path = followed ? "/link" : "/a";
    const result = await run(fs, ["-L", "-D", "stat", path, "-maxdepth", "0", "-print"]);
    assert.deepEqual(result, {
      exitCode: 0, stdout: `${path}\n`,
      stderr: `find: virtual lstat "${path}"\n${followed ? 'find: virtual stat "/link"\n' : ""}`,
    });
    assert.equal(lookup.mock.callCount(), followed ? 3 : 1);
    assert.equal(forget.mock.callCount(), lookup.mock.callCount());
  });
}

test("find combines tree and stat debug without fetching name-only leaves", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/input");
  await writeFuseFile(fs, "/input/leaf", new Uint8Array());
  const lookup = t.mock.method(fs, "lookup");
  const args = ["/input", "-maxdepth", "1", "-print"];
  const plain = await run(fs, args);
  const plainCalls = lookup.mock.callCount();
  lookup.mock.resetCalls();
  const debug = await run(fs, ["-D", "tree,stat", ...args]);
  assert.equal(debug.exitCode, 0, debug.stderr);
  assert.equal(debug.stdout, plain.stdout);
  assert.ok(debug.stderr.startsWith("find: virtual expression tree"));
  assert.ok(debug.stderr.includes('find: virtual lstat (resolve) "/input"\n'));
  assert.ok(!debug.stderr.includes('"/input/leaf"'));
  assert.equal(lookup.mock.callCount(), plainCalls);
  assert.ok(lookup.mock.calls.every(call => new TextDecoder().decode(call.arguments[1]) !== "leaf"));
});

test("find stat debug includes reference reads and escaped paths", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a\nfile", new Uint8Array());
  const result = await run(fs, ["-D", "stat", "/a\nfile", "-maxdepth", "0", "-newer", "/a\nfile"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: 'find: virtual lstat "/a\\nfile"\nfind: virtual lstat "/a\\nfile"\n' });
});

for (const failure of ["abort", "pipe"] as const) {
  test(`find stat debug releases memory and stops before metadata on ${failure}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/a", new Uint8Array());
    const lookup = t.mock.method(fs, "lookup");
    const controller = new AbortController();
    let held = 0, writes = 0;
    const pending = run(fs, ["-D", "stat", "/a", "-maxdepth", "0"], {
      signal: controller.signal,
      memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
      stderr: { async write(bytes) {
        writes++;
        assert.ok(bytes.length <= 4096);
        if (failure === "abort") controller.abort();
        else throw new FsError("EPIPE");
      } },
    });
    if (failure === "abort") await assert.rejects(pending, { name: "AbortError" });
    else assert.equal((await pending).exitCode, 141);
    assert.equal(writes, 1);
    assert.equal(lookup.mock.callCount(), 0);
    assert.equal(held, 0);
  });
}

test("find stat debug awaits stderr before requesting metadata", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array());
  const lookup = t.mock.method(fs, "lookup");
  let start!: () => void, resume!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const writable = new Promise<void>(resolve => { resume = resolve; });
  let held = 0;
  const result = run(fs, ["-D", "stat", "/a", "-maxdepth", "0", "-print"], {
    memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
    stderr: { async write() { start(); await writable; } },
  });
  await Promise.race([started, result.then(() => assert.fail("debug must write before completion"))]);
  assert.equal(lookup.mock.callCount(), 0);
  assert.ok(held > 0);
  resume();
  assert.equal((await result).stdout, "/a\n");
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal(held, 0);
});

test("find stat debug streams long escaped paths within its admitted memory", async t => {
  const fs = createMemoryFuseFileSystem();
  const lookup = t.mock.method(fs, "lookup");
  const controller = new AbortController();
  const path = "/" + "a".repeat(254) + "😀" + '\n"'.repeat(3000);
  let debug = "", held = 0, writes = 0;
  await assert.rejects(run(fs, ["-D", "stat", path, "-maxdepth", "0"], {
    signal: controller.signal,
    memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
    stderr: { async write(bytes) {
      writes++;
      assert.ok(bytes.length <= 4096 && bytes.length <= held);
      debug += new TextDecoder().decode(bytes);
      if (debug.endsWith("\n")) controller.abort();
    } },
  }), { name: "AbortError" });
  assert.equal(debug, `find: virtual lstat ${JSON.stringify(path)}\n`);
  assert.ok(writes > 1);
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(held, 0);
});

test("find combined stat help does not access virtual files or render traversal diagnostics", async () => {
  const fs = new Proxy(createMemoryFuseFileSystem(), {
    get() { assert.fail("help must not access the filesystem"); },
  });
  const result = await run(fs, ["-D", "stat,help", "/missing", "-newer", "/reference"]);
  assert.equal(result.exitCode, 0);
  assert.ok(result.stdout.includes("stat  Trace virtual metadata requests"));
  assert.equal(result.stderr, "");
});
