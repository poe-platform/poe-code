import assert from "node:assert/strict";
import { test, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { mkdirFusePath, removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { resolveFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

for (const operation of ["rm", "conditional rm", "conditional chmod"] as const) {
  test(`${operation} preserves lower data and retained ancestor guards`, async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    const fs = createOverlayFuseFileSystem({ lower, upper });
    onTestFinished(async () => { await fs.destroy(); await lower.destroy(); await upper.destroy(); });
    await mkdirFusePath(lower, "/workspace/docs", { recursive: true });
    const path = "/workspace/docs/architecture.md", bytes = new TextEncoder().encode("# Docs\n");
    await writeFuseFile(lower, path, bytes);
    const parent = await resolveFusePath(fs, "/workspace/docs"), file = await resolveFusePath(fs, path);
    const options = { signal: new AbortController().signal, ancestors: parent.ancestors, expected: file.attr.revision! };
    try {
      if (operation === "rm") await removeFusePath(fs, path, { signal: options.signal });
      else if (operation === "conditional rm") await fs.unlink!(parent.ino, new TextEncoder().encode("architecture.md"), options);
      else await fs.setattr!(file.ino, { mode: 0o600 }, undefined, options);
      if (operation === "conditional chmod") {
        assert.equal((await statFusePath(fs, path)).mode! & 0o7777, 0o600);
        assert.deepEqual((await readFuseDirectory(upper, "/")).map(entry => new TextDecoder().decode(entry.name)), ["workspace"]);
      } else {
        await assert.rejects(statFusePath(fs, path), { code: "ENOENT" });
        // Lower-only removal needs a whiteout, not materialized upper ancestors.
        assert.deepEqual(await readFuseDirectory(upper, "/"), []);
      }
      assert.deepEqual(await readFuseFile(lower, path), bytes);
      assert.equal((await statFusePath(lower, path)).mode, file.attr.mode);
    } finally { await file.forget(); await parent.forget(); }
  });
}

test("ordinary rm forwards cancellation before publishing a lower whiteout", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  onTestFinished(async () => { await fs.destroy(); await lower.destroy(); await upper.destroy(); });
  await mkdirFusePath(lower, "/work"); await writeFuseFile(lower, "/work/file", Uint8Array.of(1));
  const controller = new AbortController(), cancelled = new Error("cancel removal");
  const access = lower.access.bind(lower);
  const spy = vi.spyOn(lower, "access").mockImplementation((ino, mask, options) => {
    controller.abort(cancelled);
    assert.equal(options?.signal?.aborted, true);
    assert.equal(options?.signal?.reason, cancelled);
    return access(ino, mask, options);
  });
  await assert.rejects(removeFusePath(fs, "/work/file", { signal: controller.signal }), error => error === cancelled);
  assert.equal(spy.mock.calls.length, 1); spy.mockRestore();
  assert.deepEqual(await readFuseFile(fs, "/work/file"), Uint8Array.of(1));
  assert.deepEqual(await readFuseDirectory(upper, "/"), []);
});

test("conditional metadata refuses a replaced retained ancestor before copying up", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  onTestFinished(async () => { await fs.destroy(); await lower.destroy(); await upper.destroy(); });
  await mkdirFusePath(lower, "/work"); await writeFuseFile(lower, "/work/file", Uint8Array.of(1), { mode: 0o640 });
  const file = await resolveFusePath(fs, "/work/file");
  const originalParent = await lower.lookup(lower.root, new TextEncoder().encode("work"));
  await lower.rename!(lower.root, new TextEncoder().encode("work"), lower.root, new TextEncoder().encode("old"));
  await mkdirFusePath(lower, "/work");
  await assert.rejects(fs.setattr!(file.ino, { mode: 0o600 }, undefined, { expected: file.attr.revision!, ancestors: file.ancestors }), { code: "EAGAIN" });
  assert.equal((await statFusePath(lower, "/old/file")).mode! & 0o777, 0o640);
  assert.deepEqual(await readFuseDirectory(upper, "/"), []);
  await lower.forget(originalParent.ino, 1); await file.forget();
});
