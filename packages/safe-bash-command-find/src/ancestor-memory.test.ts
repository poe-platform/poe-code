import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

function memory() {
  let live = 0, peak = 0, reservations = 0;
  return {
    get live() { return live; }, get peak() { return peak; }, get reservations() { return reservations; },
    reserve(bytes: number) {
      assert.ok(bytes > 0);
      reservations++;
      live += bytes;
      peak = Math.max(peak, live);
      let released = false;
      return () => { assert.equal(released, false); released = true; live -= bytes; };
    },
  };
}

async function run(fs: CommandContext["fs"], args: string[], options: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...options,
  });
  return { ...result, stdout, stderr };
}

for (const depth of [3, 6]) {
  test(`find retains linear ancestor membership for ${depth} edges`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const paths = Array.from({ length: depth + 1 }, (_, index) => "/d" + "/d".repeat(index));
    await mkdirFusePath(fs, paths.at(-1)!, { recursive: true });
    const physical = new Set(paths.map(path => Buffer.from(path).toString("hex")));
    const sets = new Map<Set<string>, number>();
    const budget = memory();
    let added = 0, removed = 0, copied = 0, peak = 0, unreserved = 0;
    const originalAdd = Set.prototype.add, originalDelete = Set.prototype.delete;
    t.mock.method(Set.prototype, "add", function (this: Set<string>, value: string) {
      if (physical.has(value) && !this.has(value)) {
        added++;
        if (budget.live === 0) unreserved++;
        sets.set(this, (sets.get(this) ?? 0) + 1);
        peak = Math.max(peak, [...sets.values()].reduce((sum, size) => sum + size, 0));
      }
      return originalAdd.call(this, value);
    });
    t.mock.method(Set.prototype, "delete", function (this: Set<string>, value: string) {
      if (physical.has(value) && this.has(value)) {
        removed++;
        sets.set(this, sets.get(this)! - 1);
      }
      return originalDelete.call(this, value);
    });
    t.mock.method(globalThis, "Set", new Proxy(Set, { construct(target, args) {
      if (args[0] instanceof target) for (const value of args[0]) if (physical.has(value)) copied++;
      return Reflect.construct(target, args);
    } }));
    assert.deepEqual(await run(fs, ["/d", "-false"], { memoryBudget: budget }), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(copied, 0, "no ancestor membership is copied");
    assert.ok(added > 0 && added <= depth + 1);
    assert.ok(peak <= depth + 1, `retained ${peak} memberships at depth ${depth}`);
    assert.equal(sets.size, 1, "one set owns the active traversal chain");
    assert.equal(removed, added, "all ancestors retire on unwind");
    assert.equal(unreserved, 0, "membership is admitted before insertion");
    assert.equal(budget.live, 0);
  });
}

test("find permits sibling and root re-entry after a child error", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/tree");
  await mkdirFusePath(fs, "/target/child", { recursive: true });
  await writeFuseFile(fs, "/target/child/file", new Uint8Array());
  await symlinkFusePath(fs, "/target", "/tree/a");
  await symlinkFusePath(fs, "/target", "/tree/b");
  const visited: string[] = [];
  const budget = memory();
  const result = await run(fs, ["-L", "/tree", "/target", "-exec", "probe", "{}", ";"], {
    memoryBudget: budget,
    async invoke(_command, args) {
      visited.push(args[0]!);
      if (args[0] === "/tree/a/child/file") throw new FsError("EACCES");
      return { exitCode: 0 };
    },
  });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("EACCES"), result.stderr);
  assert.ok(!result.stderr.includes("ELOOP"), result.stderr);
  assert.ok(visited.includes("/tree/b/child/file"));
  assert.ok(visited.includes("/target/child/file"));
  assert.ok(budget.peak > 0);
  assert.equal(budget.live, 0);
});

test("find rejects a genuine ancestor cycle and releases membership", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/tree/child", { recursive: true });
  await symlinkFusePath(fs, "/tree", "/tree/child/loop");
  const budget = memory();
  const result = await run(fs, ["-L", "/tree", "-false"], { memoryBudget: budget });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("ELOOP"), result.stderr);
  assert.ok(budget.peak > 0);
  assert.equal(budget.live, 0);
});

for (const failure of ["memory", "owner", "cancel", "pipe", "quit"] as const) {
  test(`find releases ancestor storage after ${failure}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/d/d/d", { recursive: true });
    const budget = memory();
    const controller = new AbortController();
    const reason = new Error("owner stopped");
    const options: Partial<CommandContext> = {
      signal: controller.signal,
      memoryBudget: { reserve(bytes) {
        if (failure === "memory" && budget.live > 0) throw reason;
        return budget.reserve(bytes);
      } },
      checkBudget() { if (failure === "owner" && budget.live > 0) throw reason; },
      stdout: { async write() {
        if (failure === "cancel") controller.abort(reason);
        if (failure === "pipe") throw new FsError("EPIPE");
      } },
    };
    const args = failure === "quit" ? ["/d", "-mindepth", "2", "-quit"]
      : ["/d", "-mindepth", "2", failure === "cancel" || failure === "pipe" ? "-print" : "-false"];
    if (failure === "memory" || failure === "owner" || failure === "cancel") {
      await assert.rejects(run(fs, args, options), error => error === reason);
    } else {
      assert.equal((await run(fs, args, options)).exitCode, failure === "pipe" ? 141 : 0);
    }
    assert.ok(budget.reservations > 0);
    assert.equal(budget.live, 0);
  });
}
