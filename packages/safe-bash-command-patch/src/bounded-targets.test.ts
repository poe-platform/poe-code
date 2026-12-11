import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { Budget, ToolError } from "safe-bash-diff-engine/shared";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { TargetDocuments } from "./stored-target.js";
import { applyStoredHunks } from "./stored-hunks.js";
import { parsePatch } from "./patch-formats.js";
import { filesystem, run } from "./helpers.test.js";
import { defaultStorageCacheBytes, PagedStorage } from "@poe-code/safe-fs/storage";

for (const args of [[], ["--atomic"]]) test(`multiple GNU patch targets share bounded document pages: ${args}`, async t => {
  const fs = await filesystem();
  const block = new Uint8Array(32768).fill(120);
  let input = "";
  for (let index = 0; index < 24; index++) {
    await writeFuseFile(fs, `/work/file${index}`, { async *[Symbol.asyncIterator]() {
      yield block; yield new TextEncoder().encode("\nold\n");
    } });
    input += `--- file${index}\n+++ file${index}\n@@ -2 +2 @@\n-old\n+new\n`;
  }
  const stores = new Set<PagedStorage>();
  const resident = () => [...stores].reduce((sum, storage) => sum + (Reflect.get(storage, "pages") as Map<unknown, unknown>).size * 16384, 0);
  let peak = 0;
  const capacities = new Set<number>();
  for (const key of ["read", "write"] as const) {
    const original = PagedStorage.prototype[key];
    t.mock.method(PagedStorage.prototype, key, async function(this: PagedStorage, ...params: unknown[]) {
      stores.add(this);
      const owner = Reflect.get(this, "cache") ?? this;
      capacities.add(Reflect.get(owner, "maxPages") * Reflect.get(this, "pageBytes"));
      const result = await Reflect.apply(original, this, params);
      peak = Math.max(peak, resident());
      return result;
    });
  }
  const result = await run("patch", args, { fs, input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual([...capacities], [defaultStorageCacheBytes]);
  // One shared document cache and one transient TargetOutput cache.
  assert.ok(peak <= 2 * defaultStorageCacheBytes, `aggregate cache grew to ${peak} bytes`);
  assert.equal(resident(), 0);
  for (let index = 0; index < 24; index++) {
    assert.equal(new TextDecoder().decode((await readFuseFile(fs, `/work/file${index}`)).subarray(-5)), "\nnew\n");
  }
  assert.equal((await readFuseDirectory(fs, "/work")).length, 24);
});

test("asymmetric patch matching rejects at the GNU boundary within 10,000 work units", async () => {
  const fs = await filesystem();
  const context: CommandContext = {
    command: "patch", args: [], cwd: "/work", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  const budget = new Budget(context, { maxWork: 10_000 });
  const documents = new TargetDocuments(budget);
  try {
    const original = await documents.load(toByteSource("same\n".repeat(1500)));
    const input = `--- target\n+++ target\n@@ -1,81 +1,81 @@\n${" same\n".repeat(80)}-absent\n+present\n`;
    const [patch] = await parsePatch(input, budget, undefined, undefined);
    assert(patch);
    // Strict matching stops at the rejected hunk, before copying unchanged output.
    await assert.rejects(applyStoredHunks(original, patch, 0, budget, false, { partial: false }, documents), error =>
      error instanceof ToolError && error.exitCode === 1 && error.message === "hunk 1 does not match target");
  } finally { await documents.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
});

for (const args of [[], ["--atomic"], ["--dry-run"], ["-D", "FEATURE"], ["--merge=diff3"], ["-b"]]) {
  test(`patch stages long targets with bounded reads and writes: ${args}`, async t => {
    const fs = await filesystem();
    const block = new Uint8Array(16384).fill(120);
    await writeFuseFile(fs, "/work/target", { async *[Symbol.asyncIterator]() {
      for (let index = 0; index < 32; index++) yield block;
      yield new TextEncoder().encode("\nold\n");
    } });
    const read = Budget.prototype.read;
    t.mock.method(Budget.prototype, "read", function(this: Budget, path: string, ...args: []): Promise<string> {
      assert.equal(path, "-", "target must not use the whole-file loader");
      return read.call(this, path, ...args);
    });
    let opens = 0, closed = 0, writes = 0;
    const core = fs, handles = new Set();
    const observed = new Proxy(core, { get(target, key) {
      if (key === "open") return async (...args: Parameters<typeof core.open>) => {
        const handle = await target.open(...args); opens++; handles.add(handle); return handle;
      };
      if (key === "read") return async (...args: Parameters<typeof core.read>) => {
        assert.ok(args[3] <= 65536); return target.read(...args);
      };
      if (key === "release") return async (...args: Parameters<typeof core.release>) => {
        if (handles.delete(args[1])) closed++; return target.release(...args);
      };
      if (key === "publish") return async (...args: Parameters<NonNullable<typeof core.publish>>) => {
        const source = args[2];
        args[2] = { async *[Symbol.asyncIterator]() {
          for await (const chunk of source) { writes++; assert.ok(chunk.length <= 16384); await Promise.resolve(); yield chunk; }
        } };
        return target.publish!(...args);
      };
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = await run("patch", args, { fs, fuse: observed, input: "--- target\n+++ target\n@@ -2 +2 @@\n-old\n+new\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(opens > 0); assert.equal(closed, opens);
    assert.equal(writes > 0, !args.includes("--dry-run"));
    const bytes = await readFuseFile(fs, "/work/target");
    const suffix = args.includes("--dry-run") ? "\nold\n" : args.includes("-D") ? "\n#ifndef FEATURE\nold\n#else\nnew\n#endif\n" : "\nnew\n";
    assert.equal(bytes.length, block.length * 32 + suffix.length);
    assert.ok(bytes.subarray(0, block.length * 32).every(byte => byte === 120));
    assert.equal(new TextDecoder().decode(bytes.subarray(block.length * 32)), suffix);
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), args.includes("-b") ? ["target", "target.orig"] : ["target"]);
  });
}

for (const failure of ["none", "spill", "write", "finish", "publish", "cancel"] as const) {
  test(`caller storage and retained publication retire after ${failure} with a two-page budget`, async t => {
    // Constrain the existing storage abstraction without adding command tuning options.
    const write = PagedStorage.prototype.write;
    t.mock.method(PagedStorage.prototype, "write", function(this: PagedStorage, ...args: Parameters<PagedStorage["write"]>) {
      Reflect.set(Reflect.get(this, "cache") ?? this, "maxPages", 2);
      return write.apply(this, args);
    });
    const fs = await filesystem();
    const block = new Uint8Array(16384).fill(120);
    await writeFuseFile(fs, "/work/target", { async *[Symbol.asyncIterator]() {
      for (let i = 0; i < 16; i++) yield block;
      yield new TextEncoder().encode("\nold\n");
    } });
    const controller = new AbortController();
    const reason = new Error("injected target failure");
    let storage = 0, storageClosed = 0, reads = 0, readsClosed = 0;
    let writes = 0, outstanding = 0, maximum = 0, publications = 0;
    const core = fs, scratch = new Set(), handles = new Set();
    const observed = new Proxy(core, { get(target, key) {
      if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof core.createAnonymous>>) => {
        const entry = await target.createAnonymous!(...args); storage++; scratch.add(entry.fh); return entry;
      };
      if (key === "write") return async (...args: Parameters<NonNullable<typeof core.write>>) => {
        if (scratch.has(args[1])) { assert.ok(args[3].length <= 16384); if (failure === "spill") throw reason; }
        return target.write!(...args);
      };
      if (key === "open") return async (...args: Parameters<typeof core.open>) => {
        const handle = await target.open(...args); reads++; handles.add(handle); return handle;
      };
      if (key === "release") return async (...args: Parameters<typeof core.release>) => {
        if (scratch.delete(args[1])) storageClosed++;
        if (handles.delete(args[1])) readsClosed++;
        return target.release(...args);
      };
      if (key === "publish") return async (...args: Parameters<NonNullable<typeof core.publish>>) => {
        if (failure === "publish") throw reason;
        const source = args[2];
        args[2] = { async *[Symbol.asyncIterator]() {
          for await (const chunk of source) {
            outstanding += chunk.length; maximum = Math.max(maximum, outstanding);
            try {
              await Promise.resolve();
              if (++writes === 3) {
                if (failure === "write") throw reason;
                if (failure === "cancel") controller.abort(reason);
              }
              yield chunk;
            } finally { outstanding -= chunk.length; }
          }
          if (failure === "finish") throw reason;
        } };
        const result = await target.publish!(...args); publications++; return result;
      };
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const operation = run("patch", [], { fs, fuse: observed, signal: controller.signal,
      input: "--- target\n+++ target\n@@ -2 +2 @@\n-old\n+new\n" });
    if (failure === "cancel") await assert.rejects(operation, error => error === reason);
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 2);
    assert.ok(storage > 0, "target data must spill through the caller backend");
    assert.equal(storageClosed, storage); assert.equal(readsClosed, reads);
    assert.ok(maximum <= 16384); assert.equal(outstanding, 0);
    assert.equal(publications, failure === "none" ? 1 : 0);
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["target"]);
    const bytes = await readFuseFile(fs, "/work/target");
    assert.equal(new TextDecoder().decode(bytes.subarray(-5)), failure === "none" ? "\nnew\n" : "\nold\n");
  });
}
