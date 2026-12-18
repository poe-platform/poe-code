import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, mkdirFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function fixture(t: TestContext) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/tree");
  await writeFuseFile(fs, "/tree/a", new Uint8Array());
  await linkFusePath(fs, "/tree/a", "/tree/b");
  await writeFuseFile(fs, "/tree/other", new Uint8Array());
  t.mock.method(fs, "open", async () => { throw new Error("metadata predicates must not open payloads"); });
  return fs;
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

// GNU findutils 4.9.0, Hard Links: -samefile selects the reference inode,
// qualified by its filesystem; following options also apply to the reference.
test("find -samefile selects actual hard links and excludes an unrelated file", async t => {
  const fs = await fixture(t);
  assert.deepEqual(await run(fs, ["/tree", "-samefile", "/tree/b"]), {
    exitCode: 0, stdout: "/tree/a\n/tree/b\n", stderr: "",
  });
});

for (const follow of ["-P", "-L", "-H"]) {
  test(`find -samefile applies ${follow} to reference and candidate symlinks`, async t => {
    const fs = await fixture(t);
    await symlinkFusePath(fs, "a", "/tree/link");
    assert.deepEqual(await run(fs, [follow, "/tree", "-samefile", "/tree/link"]), {
      exitCode: 0, stdout: follow === "-P" ? "/tree/link\n" : follow === "-L" ? "/tree/a\n/tree/b\n/tree/link\n" : "/tree/a\n/tree/b\n", stderr: "",
    });
    assert.deepEqual(await run(fs, [follow, "/tree/link", "-samefile", "/tree/a"]), {
      exitCode: 0, stdout: follow === "-P" ? "" : "/tree/link\n", stderr: "",
    });
    await symlinkFusePath(fs, "missing", "/tree/dangling");
    assert.deepEqual(await run(fs, [follow, "/tree/dangling", "-samefile", "/tree/dangling"]), {
      exitCode: 0, stdout: "/tree/dangling\n", stderr: "",
    });
  });
}

for (const operand of [undefined, "/missing"]) {
  test(`find validates -samefile ${operand} before actions`, async t => {
    const fs = await fixture(t);
    const unlink = t.mock.fn(fs.unlink!.bind(fs));
    fs.unlink = unlink;
    const result = await run(fs, ["/tree/a", "-delete", "-samefile", ...(operand === undefined ? [] : [operand])]);
    assert.equal(result.exitCode, operand === undefined ? 2 : 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(operand === undefined ? "-samefile requires an argument" : "ENOENT"), result.stderr);
    assert.equal(unlink.mock.callCount(), 0);
    assert.ok(await statFusePath(fs, "/tree/a"));
  });
}

for (const different of ["dev", "identityDomain"] as const) {
  test(`find -samefile rejects colliding inode numbers with a different ${different}`, async t => {
    const fs = await fixture(t);
    const reference = await statFusePath(fs, "/tree/a");
    const lookup = fs.lookup.bind(fs);
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      const entry = await lookup(...args);
      return new TextDecoder().decode(args[1]) === "other"
        ? { ...entry, attr: { ...entry.attr, ino: reference.ino!, [different]: different === "dev" ? reference.dev! + 1n : {} } }
        : entry;
    });
    assert.deepEqual(await run(fs, ["/tree/other", "-samefile", "/tree/a"]), {
      exitCode: 0, stdout: "", stderr: "",
    });
  });
}

for (const missing of ["dev", "ino", "identityDomain"] as const) {
  test(`find -samefile rejects unqualified reference identity without ${missing} before actions`, async t => {
    const fs = await fixture(t);
    const lookup = fs.lookup.bind(fs);
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      const entry = await lookup(...args);
      const attr = { ...entry.attr };
      delete attr[missing];
      return { ...entry, attr };
    });
    const unlink = t.mock.fn(fs.unlink!.bind(fs));
    fs.unlink = unlink;
    const result = await run(fs, ["/tree/a", "-delete", "-samefile", "/tree/b"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("file identity unavailable"), result.stderr);
    assert.equal(unlink.mock.callCount(), 0);
  });
}

for (const outcome of ["match", "missing", "cancel", "budget"] as const) {
  test(`find -samefile releases metadata and admitted storage after ${outcome}`, async t => {
    const fs = await fixture(t);
    const controller = new AbortController();
    const reason = new Error("owner stopped");
    let acquired = 0, live = 0;
    const lookup = fs.lookup.bind(fs);
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      assert.ok(live > 0, "admit expression before reference lookup");
      const entry = await lookup(...args);
      acquired++;
      if (outcome === "cancel") controller.abort(reason);
      return entry;
    });
    const forget = t.mock.method(fs, "forget");
    const promise = run(fs, ["/tree/a", "-samefile", outcome === "missing" ? "/tree/missing" : "/tree/b"], {
      signal: controller.signal,
      checkBudget() { if (outcome === "budget" && acquired) throw reason; },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    });
    if (outcome === "cancel" || outcome === "budget") await assert.rejects(promise, error => error === reason);
    else {
      const result = await promise;
      assert.equal(result.exitCode, outcome === "missing" ? 1 : 0, result.stderr);
      assert.equal(result.stdout, outcome === "missing" ? "" : "/tree/a\n");
    }
    assert.equal(forget.mock.calls.reduce((count, call) => count + call.arguments[1], 0), acquired);
    assert.equal(live, 0);
  });
}

test("find -samefile preserves caller directory caps", async t => {
  const fs = await fixture(t);
  const result = await run(fs, ["/tree", "-samefile", "/tree/a"], {}, 1);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("EFBIG"), result.stderr);
});

test("find -samefile snapshots a shared reference once alongside timestamp tests", async t => {
  const fs = await fixture(t);
  const lookup = t.mock.method(fs, "lookup");
  assert.deepEqual(await run(fs, ["/tree/a", "-samefile", "/tree/b", "!", "-newer", "/tree/b", "-samefile", "/tree/b"]), {
    exitCode: 0, stdout: "/tree/a\n", stderr: "",
  });
  assert.equal(lookup.mock.calls.filter(call => new TextDecoder().decode(call.arguments[1]) === "b").length, 1);
});

test("find -samefile reports missing candidate identity only when evaluated", async t => {
  const fs = await fixture(t);
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    if (new TextDecoder().decode(args[1]) !== "other") return entry;
    const { identityDomain: ignored, ...attr } = entry.attr;
    return { ...entry, attr };
  });
  const result = await run(fs, ["/tree/other", "-samefile", "/tree/a"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("file identity unavailable"), result.stderr);
  assert.deepEqual(await run(fs, ["/tree/other", "-true", "-o", "-samefile", "/tree/a"]), {
    exitCode: 0, stdout: "/tree/other\n", stderr: "",
  });
});

for (const hook of ["work", "memory", "abort"] as const) {
  test(`find -samefile rejects ${hook} before reference lookup`, async t => {
    const fs = await fixture(t);
    const denied = new Error(hook);
    const lookup = t.mock.method(fs, "lookup");
    await assert.rejects(run(fs, ["/tree/a", "-samefile", "/tree/b"],
      hook === "work" ? { checkBudget() { throw denied; } }
        : hook === "memory" ? { memoryBudget: { reserve() { throw denied; } } }
        : { signal: AbortSignal.abort(denied) }), error => error === denied);
    assert.equal(lookup.mock.callCount(), 0);
  });
}

test("find -samefile preserves native reference filename bytes", async t => {
  const fs = await fixture(t);
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", (...[parent, name, options]: Parameters<typeof lookup>) => lookup(parent,
    name.length === 1 && name[0] === 255 ? new TextEncoder().encode("b") : name, options));
  const argumentValues = createCommandArguments(["/tree/a", "-samefile",
    shellValueFromBytes(Uint8Array.of(47, 116, 114, 101, 101, 47, 255))]);
  assert.deepEqual(await run(fs, argumentValues.args, { argumentValues }), {
    exitCode: 0, stdout: "/tree/a\n", stderr: "",
  });
});
