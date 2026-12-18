import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tree");
  await writeFuseFile(fs, "/target", new Uint8Array());
  await symlinkFusePath(fs, "../target", "/tree/link");
  await symlinkFusePath(fs, "../missing", "/tree/dangling");
  return fs;
}

async function run(args: readonly string[], overrides: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env: {}, fs: await fixture(),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...overrides,
  });
  return { ...result, stdout, stderr };
}

// GNU findutils 4.9: -lname tests stored link text, with the selected follow policy.
for (const [predicate, pattern, expected] of [
  ["-lname", "../target", "/tree/link\n"],
  ["-lname", "../t?rget", "/tree/link\n"],
  ["-lname", "*target", "/tree/link\n"],
  ["-lname", "../TARGET", ""],
  ["-ilname", "../TARGET", "/tree/link\n"],
  ["-lname", "/target", ""],
  ["-lname", "../missing", "/tree/dangling\n"],
] as const) {
  test(`find ${predicate} ${pattern} matches stored target text`, async () => {
    assert.deepEqual(await run(["/tree", predicate, pattern]), { exitCode: 0, stdout: expected, stderr: "" });
  });
}

for (const follow of ["-P", "-H", "-L"]) {
  for (const root of ["/tree", "/tree/link", "/tree/dangling", "/target"]) {
    test(`find ${follow} ${root} -lname honors link policy`, async () => {
      const expected = root === "/target" ? "" : root === "/tree/dangling" ? "/tree/dangling\n"
        : root === "/tree/link" ? follow === "-P" ? "/tree/link\n" : ""
        : "/tree/dangling\n" + (follow === "-L" ? "" : "/tree/link\n");
      assert.deepEqual(await run([follow, root, "-lname", "*"]), { exitCode: 0, stdout: expected, stderr: "" });
    });
  }
}

test("find link predicates preserve non-UTF-8 targets and patterns", async () => {
  const fs = await fixture();
  const target = Uint8Array.of(46, 46, 47, 255);
  const values = createCommandArguments(["/tree/link", "-lname", shellValueFromBytes(target)]);
  assert.deepEqual(await run(values.args, { argumentValues: values,
    fs: { ...fs, async readlink() { return target; } },
  }), { exitCode: 0, stdout: "/tree/link\n", stderr: "" });
});

test("find link predicates do not open payloads or read links for regular files and skipped expressions", async () => {
  const fs = await fixture();
  let reads = 0;
  const guarded = { ...fs,
    async open(): Promise<never> { assert.fail("metadata predicates must not open files"); },
    async readlink(...args: Parameters<typeof fs.readlink>) { reads++; return fs.readlink(...args); },
  };
  assert.equal((await run(["/target", "-lname", "*"], { fs: guarded })).exitCode, 0);
  assert.equal((await run(["/tree/link", "-false", "-lname", "*"], { fs: guarded })).exitCode, 0);
  assert.equal(reads, 0);
  assert.equal((await run(["/tree/link", "-lname", "*"], { fs: guarded })).stdout, "/tree/link\n");
  assert.equal(reads, 1);
});

for (const predicate of ["-lname", "-ilname"]) {
  test(`find ${predicate} diagnoses a missing pattern before traversal`, async () => {
    const result = await run(["/tree", predicate]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(`${predicate} requires an argument`), result.stderr);
  });
}

for (const outcome of ["success", "memory", "read error", "abort", "work", "output"] as const) {
  test(`find releases link lookups and memory after ${outcome}`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const controller = new AbortController();
    const reason = new Error(outcome);
    let held = 0, reads = 0, acquired = 0, forgotten = 0;
    const lookup = fs.lookup.bind(fs);
    const forget = fs.forget.bind(fs);
    const readlink = fs.readlink.bind(fs);
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => { const entry = await lookup(...args); acquired++; return entry; });
    t.mock.method(fs, "forget", async (...args: Parameters<typeof forget>) => { forgotten += Number(args[1]); await forget(...args); });
    t.mock.method(fs, "readlink", async (...args: Parameters<typeof readlink>) => {
      reads++;
      assert.ok(held >= 128 + 9 * 8, "target storage is admitted before readlink");
      if (outcome === "read error") throw reason;
      const target = await readlink(...args);
      if (outcome === "abort") controller.abort(reason);
      return target;
    });
    const promise = run(["/tree/link", "-maxdepth", "0", "-lname", "*"], {
      fs, signal: controller.signal,
      checkBudget() { if (outcome === "work" && reads) throw reason; },
      memoryBudget: { reserve(bytes) {
        if (outcome === "memory" && acquired > 0) throw reason;
        held += bytes;
        let released = false;
        return () => { assert.equal(released, false); released = true; held -= bytes; };
      } },
      ...(outcome === "output" ? { stdout: { async write() { throw reason; } } } : {}),
    });
    if (["memory", "abort", "work"].includes(outcome)) await assert.rejects(promise, error => error === reason);
    else assert.equal((await promise).exitCode, outcome === "success" ? 0 : 1);
    assert.equal(held, 0);
    assert.equal(forgotten, acquired);
    assert.equal(reads, outcome === "memory" ? 0 : 1);
  });
}

test("find checks the owning budget inside link glob matching", async () => {
  const fs = await fixture();
  await symlinkFusePath(fs, "a".repeat(512), "/long");
  const reason = new Error("matching stopped");
  let read = false, checks = 0;
  await assert.rejects(run(["/long", "-lname", "*z"], {
    fs: { ...fs, async readlink(...args) { const value = await fs.readlink(...args); read = true; return value; } },
    checkBudget() { if (read && ++checks === 8) throw reason; },
  }), error => error === reason);
  assert.equal(checks, 8);
});

test("find link matching preserves the caller directory cap", async () => {
  let stderr = "";
  const result = await createFindCommand({ limits: { maxDirectoryEntries: 1 } }).execute({
    command: "find", args: ["/tree", "-lname", "*"], cwd: "/", env: {}, fs: await fixture(),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() { assert.fail("directory admission must precede matches"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes("EFBIG"), stderr);
});

for (const failure of ["memory", "work", "abort", "syntax"] as const) {
  test(`find admits link patterns and releases them after ${failure}`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const reason = new Error(failure);
    const lookup = t.mock.method(fs, "lookup");
    let held = 0;
    const promise = run(["/tree/link", "-lname", "*", ...(failure === "syntax" ? ["-unsupported"] : [])], {
      fs,
      signal: failure === "abort" ? AbortSignal.abort(reason) : new AbortController().signal,
      checkBudget() { if (failure === "work") throw reason; },
      memoryBudget: { reserve(bytes) {
        if (failure === "memory") throw reason;
        held += bytes;
        return () => { held -= bytes; };
      } },
    });
    if (failure === "syntax") assert.equal((await promise).exitCode, 2);
    else await assert.rejects(promise, error => error === reason);
    assert.equal(held, 0);
    assert.equal(lookup.mock.callCount(), 0);
  });
}
