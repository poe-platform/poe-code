import assert from "node:assert/strict";
import { test } from "vitest";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { OverlayFileSystem } from "../src/fs/overlay/index.js";

for (const operation of ["rm", "conditional rm", "conditional chmod"] as const) {
  test(operation === "conditional rm" ? "conditional rm rejects before copying up lower-only ancestors"
    : `${operation} copies up lower-only ancestors`, async () => {
    const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
    await lower.mkdir("/workspace/docs", { recursive: true });
    const path = "/workspace/docs/architecture.md";
    const bytes = new TextEncoder().encode("# Docs\n");
    await lower.writeFile(path, bytes);
    const fs = new OverlayFileSystem({ lower, upper });
    const ancestors = await Promise.all(["/", "/workspace", "/workspace/docs"].map(async path => ({ path, stat: await fs.lstat(path) })));
    let guarded = 0;
    const options = {
      signal: new AbortController().signal,
      ancestors,
      parent: ancestors.at(-1)!.stat,
      expected: await fs.lstat(path),
      commitGuard: () => { guarded++; return true as const; },
    };
    if (operation === "conditional rm") {
      await assert.rejects(fs.rm(path, { ...options, force: true }), { code: "ENOTSUP" });
      assert.deepEqual(await fs.readFile(path), bytes);
      assert.deepEqual(await upper.readdir("/"), []);
      assert.equal(guarded, 0);
    } else if (operation === "rm") {
      await fs.rm(path, { signal: options.signal, force: true });
      await assert.rejects(fs.lstat(path), { code: "ENOENT" });
      assert.equal(guarded, 0);
    } else {
      await fs.chmod(path, 0o600, options);
      assert.equal((await fs.stat(path)).mode & 0o7777, 0o600);
      assert.ok(guarded > 0);
    }
    assert.deepEqual(await lower.readFile(path), bytes);
    assert.equal((await lower.stat(path)).mode & 0o7777, options.expected.mode & 0o7777);
    if (operation !== "conditional rm") assert.deepEqual((await upper.readdir("/")).map(entry => entry.name), ["workspace"]);
  });
}

test("ordinary rm forwards cancellation during copy-up and cleans aborted stages", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.mkdir("/work");
  await lower.writeFile("/work/file", new Uint8Array([1]));
  const fs = new OverlayFileSystem({ lower, upper });
  const controller = new AbortController();
  const cancelled = new Error("cancel copy-up");
  const chmod = upper.chmod.bind(upper);
  let copies = 0;
  upper.chmod = async (path, mode, options) => {
    assert.deepEqual(options, { signal: controller.signal });
    copies++;
    controller.abort(cancelled);
    return chmod(path, mode, options);
  };
  await assert.rejects(fs.rm("/work/file", { signal: controller.signal }), error => error === cancelled);
  assert.equal(copies, 1);
  assert.deepEqual(await fs.readFile("/work/file"), new Uint8Array([1]));
  assert.deepEqual(await upper.readdir("/"), []);
});
