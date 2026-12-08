import assert from "node:assert/strict";
import { test } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { resolveFusePath } from "../src/fs/fuse-runtime.js";

test("FUSE path traversal preserves the requested operand in missing-entry diagnostics", async () => {
  const backing = new MemoryFileSystem();
  await backing.mkdir("/dir");
  const fs = backing.fuse!;
  await assert.rejects(resolveFusePath(fs, "/dir/missing"), { code: "ENOENT", path: "/dir/missing", syscall: "lookup" });
  await fs.destroy();
});

test("FUSE path error annotation preserves existing backend paths and opaque failures", async () => {
  const fs = new MemoryFileSystem().fuse!;
  for (const reason of [new FsError("EACCES", { path: "/provider" }), new Error("host failure"), null, false]) {
    const failing = { ...fs, async lookup() { throw reason; } };
    await assert.rejects(resolveFusePath(failing, "/operand"), error => error === reason);
  }
  await fs.destroy();
});

test("FUSE path error annotation retains backend-specific diagnostics", async () => {
  const fs = new MemoryFileSystem().fuse!;
  const reason = new FsError("EFBIG", { syscall: "lookup", message: "decoded input byte limit exceeded" });
  const failing = { ...fs, async lookup() { throw reason; } };
  await assert.rejects(resolveFusePath(failing, "/operand"), {
    code: "EFBIG", path: "/operand", cause: reason,
    message: "EFBIG: decoded input byte limit exceeded, lookup '/operand'",
  });
  await fs.destroy();
});

test("FUSE path error annotation preserves cancellation reasons including falsey values", async () => {
  const fs = new MemoryFileSystem().fuse!;
  for (const reason of [new FsError("ENOENT"), null, false, 0, ""]) {
    const controller = new AbortController();
    const failing = { ...fs, async lookup() { controller.abort(reason); throw reason; } };
    await assert.rejects(resolveFusePath(failing, "/operand", { signal: controller.signal }), error => error === reason);
  }
  await fs.destroy();
});
