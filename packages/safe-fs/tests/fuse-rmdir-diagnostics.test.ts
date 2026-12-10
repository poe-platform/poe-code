import { expect, it } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { BytePath } from "../src/contracts/object.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { mkdirFusePath, rmdirFusePath } from "../src/fs/fuse-path-mutations.js";

it("reports the caller's path and rmdir operation when the native view refuses removal", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/parent/child", { recursive: true });
    const view = createReadOnlyFuseFileSystem(fs);
    await expect(rmdirFusePath(view, "/parent/child")).rejects.toMatchObject({ code: "EROFS", syscall: "rmdir", path: "/parent/child" });
    await expect(rmdirFusePath(fs, "/missing/child")).rejects.toMatchObject({ code: "ENOENT", syscall: "lookup", path: "/missing/child" });
  } finally { await fs.destroy(); }
});

it("preserves supplied provider diagnostics and releases the resolved parent", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/parent");
    const failure = new FsError("EACCES", { syscall: "native-remove", path: "/provider", message: "specific refusal" });
    let forgotten = 0;
    const view = { ...fs,
      async rmdir() { throw failure; },
      async forget(...args: Parameters<typeof fs.forget>) { forgotten++; return fs.forget(...args); },
    };
    await expect(rmdirFusePath(view, "/parent/child")).rejects.toBe(failure);
    expect(forgotten).toBe(1);
  } finally { await fs.destroy(); }
});

for (const reason of [false, 0, "", new FsError("EIO")]) {
  it(`preserves cancellation identity during native rmdir: ${String(reason)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const view = { ...fs, async rmdir() { controller.abort(reason); throw new FsError("EROFS"); } };
    try { await expect(rmdirFusePath(view, "/child", { signal: controller.signal })).rejects.toBe(reason); }
    finally { await fs.destroy(); }
  });
}

it("does not invent a UTF-8 display path for byte names", async () => {
  const fs = createMemoryFuseFileSystem();
  const view = { ...fs, async rmdir() { throw new FsError("ENOTSUP"); } };
  try {
    await expect(rmdirFusePath(view, new BytePath(Uint8Array.of(47, 255)))).rejects.toMatchObject({ code: "ENOTSUP", syscall: "rmdir" });
    await rmdirFusePath(view, new BytePath(Uint8Array.of(47, 255))).catch(error => expect(error.path).toBeUndefined());
  } finally { await fs.destroy(); }
});
