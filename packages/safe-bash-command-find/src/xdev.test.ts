import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function fixture(t: TestContext, boundary: "dev" | "identityDomain" = "dev", missing?: { name: string; field: "dev" | "identityDomain" }) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/d/same", { recursive: true });
  await mkdirFusePath(fs, "/d/sub");
  await writeFuseFile(fs, "/d/same/b", new Uint8Array());
  await writeFuseFile(fs, "/d/sub/a", new Uint8Array());
  await symlinkFusePath(fs, "/d/sub", "/d/link");
  const domain = {}, otherDomain = {};
  const originalLookup = fs.lookup.bind(fs);
  const lookup = t.mock.method(fs, "lookup", async (...args: Parameters<typeof originalLookup>) => {
    const entry = await originalLookup(...args);
    const name = new TextDecoder().decode(args[1]);
    const attr = { ...entry.attr };
    attr.dev = boundary === "dev" && name === "sub" ? 1n : 0n;
    attr.identityDomain = boundary === "identityDomain" && name === "sub" ? otherDomain : domain;
    if (missing?.name === name) delete attr[missing.field];
    return { ...entry, attr };
  });
  const forget = t.mock.method(fs, "forget");
  const opendir = t.mock.method(fs, "opendir");
  const releasedir = t.mock.method(fs, "releasedir");
  const scan = t.mock.fn(async () => { throw new Error("xdev must not prewalk a subtree"); });
  Reflect.set(fs, "scanTree", scan);
  return { fs, lookup, forget, opendir, releasedir, scan };
}

async function run(fs: CommandContext["fs"], args: readonly string[], options: Partial<CommandContext> = {}, maxDirectoryEntries?: number) {
  let stdout = "", stderr = "";
  const result = await createFindCommand(maxDirectoryEntries === undefined ? {} : { limits: { maxDirectoryEntries } }).execute({
    command: "find", args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...options,
  });
  return { ...result, stdout, stderr };
}

// GNU findutils 4.9.0, Filesystems: visit mount points, but do not descend
// into another filesystem; each starting point supplies its own boundary.
for (const option of ["-xdev", "-mount"]) {
  test(`find ${option} visits the boundary and traverses same-device directories`, async t => {
    const { fs, lookup, forget, opendir, releasedir, scan } = await fixture(t);
    assert.deepEqual(await run(fs, ["/d", option]), {
      exitCode: 0, stdout: "/d\n/d/link\n/d/same\n/d/same/b\n/d/sub\n", stderr: "",
    });
    assert.equal(scan.mock.callCount(), 0);
    assert.ok(lookup.mock.calls.every(call => new TextDecoder().decode(call.arguments[1]) !== "a"));
    assert.equal(opendir.mock.callCount(), 2, "only the root and same-device directory are listed");
    assert.equal(releasedir.mock.callCount(), opendir.mock.callCount());
    assert.equal(forget.mock.callCount(), lookup.mock.callCount());
  });
}

test("find xdev qualifies device numbers by their identity domain", async t => {
  const { fs } = await fixture(t, "identityDomain");
  assert.deepEqual(await run(fs, ["/d", "-xdev"]), {
    exitCode: 0, stdout: "/d\n/d/link\n/d/same\n/d/same/b\n/d/sub\n", stderr: "",
  });
});

test("find xdev resets the boundary for each root and keeps depth-first evaluation", async t => {
  const { fs } = await fixture(t);
  assert.deepEqual(await run(fs, ["/d", "/d/sub", "-xdev", "-depth"]), {
    exitCode: 0, stdout: "/d/link\n/d/same/b\n/d/same\n/d/sub\n/d\n/d/sub/a\n/d/sub\n", stderr: "",
  });
});

test("find without xdev still descends across devices", async t => {
  const { fs } = await fixture(t);
  assert.deepEqual(await run(fs, ["/d", "-depth"]), {
    exitCode: 0, stdout: "/d/link\n/d/same/b\n/d/same\n/d/sub/a\n/d/sub\n/d\n", stderr: "",
  });
});

test("find xdev checks batched directory metadata before descending", async t => {
  const { fs } = await fixture(t);
  const batch = t.mock.fn<NonNullable<typeof fs.statChildren>>(async (parent, names) => {
    const stats = [];
    for (const name of names) {
      const entry = await fs.lookup(parent, name);
      try { stats.push(entry.attr); }
      finally { await fs.forget(entry.ino, 1); }
    }
    return stats;
  });
  fs.statChildren = batch;
  assert.deepEqual(await run(fs, ["/d", "-xdev", "-size", "+0c", "-o", "-print"]), {
    exitCode: 0, stdout: "/d\n/d/same\n/d/same/b\n/d/sub\n", stderr: "",
  });
  assert.ok(batch.mock.callCount() > 0);
});

test("find xdev is global even in a short-circuited expression", async t => {
  const { fs } = await fixture(t);
  assert.deepEqual(await run(fs, ["/d", "-true", "-o", "-xdev"]), {
    exitCode: 0, stdout: "/d\n/d/link\n/d/same\n/d/same/b\n/d/sub\n", stderr: "",
  });
});

for (const follow of ["-P", "-H", "-L"]) {
  test(`find xdev compares the followed target under ${follow}`, async t => {
    const { fs } = await fixture(t);
    assert.deepEqual(await run(fs, [follow, "/d", "-xdev"]), {
      exitCode: 0, stdout: "/d\n/d/link\n/d/same\n/d/same/b\n/d/sub\n", stderr: "",
    });
    assert.deepEqual(await run(fs, [follow, "/d/link", "-xdev"]), {
      exitCode: 0, stdout: follow === "-P" ? "/d/link\n" : "/d/link\n/d/link/a\n", stderr: "",
    });
  });
}

for (const field of ["dev", "identityDomain"] as const) {
  for (const name of ["d", "sub"]) {
    test(`find xdev diagnoses missing ${field} on ${name} without descending`, async t => {
      const { fs, lookup } = await fixture(t, "dev", { name, field });
      const result = await run(fs, ["/d", "-xdev"]);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("device identity unavailable"), result.stderr);
      assert.ok(result.stderr.includes(name === "d" ? "/d" : "/d/sub"), result.stderr);
      assert.ok(lookup.mock.calls.every(call => new TextDecoder().decode(call.arguments[1]) !== "a"));
      if (name === "sub") assert.ok(result.stdout.includes("/d/same/b\n"));
    });
  }
}

test("find xdev preserves directory admission", async t => {
  const { fs, opendir, releasedir } = await fixture(t);
  const result = await run(fs, ["/d", "-xdev"], {}, 1);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("EFBIG"), result.stderr);
  assert.equal(releasedir.mock.callCount(), opendir.mock.callCount());
});

for (const outcome of ["success", "cancel", "budget"] as const) {
  test(`find xdev releases handles and memory after ${outcome}`, async t => {
    const { fs, lookup, forget, opendir, releasedir } = await fixture(t);
    const controller = new AbortController();
    const denied = new Error("stopped");
    let live = 0;
    const promise = run(fs, ["/d", "-xdev", "-print"], {
      signal: controller.signal,
      stdout: { async write() { if (outcome === "cancel") controller.abort(denied); } },
      checkBudget() { if (outcome === "budget" && lookup.mock.callCount() > 1) throw denied; },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    });
    if (outcome === "success") assert.equal((await promise).exitCode, 0);
    else await assert.rejects(promise, error => error === denied);
    assert.equal(live, 0);
    assert.equal(forget.mock.callCount(), lookup.mock.callCount());
    assert.equal(releasedir.mock.callCount(), opendir.mock.callCount());
  });
}
