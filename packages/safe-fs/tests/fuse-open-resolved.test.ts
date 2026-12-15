import { expect, it, vi } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { openFuseFile, resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

it("opens a borrowed target without resolving its pathname or consuming its references", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("hello"));
  const resolved = await resolveFusePath(fs, "/input");
  const lookup = vi.spyOn(fs, "lookup");
  const forget = vi.spyOn(resolved, "forget");
  const file = await openFuseFile(fs, "/diagnostic-name", { flag: "r", resolved });
  expect(forget).not.toHaveBeenCalled();
  await resolved.forget();
  try {
    expect(file.ino).toBe(resolved.ino);
    expect(file.canonicalPath).toBe(resolved.canonicalPath);
    expect(await fs.read(file.ino, file.fh, 0n, 5)).toEqual(new TextEncoder().encode("hello"));
    expect(lookup).not.toHaveBeenCalled();
  } finally { await file.release(); }
  expect(forget).toHaveBeenCalledTimes(1);
  await fs.destroy();
});

it.each(["open", "getattr"] as const)("retains caller lookup ownership when %s fails", async operation => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new Uint8Array());
  const resolved = await resolveFusePath(fs, "/input");
  const forget = vi.spyOn(resolved, "forget");
  const release = vi.spyOn(fs, "release");
  vi.spyOn(fs, operation).mockRejectedValueOnce(new FsError("EIO"));
  await expect(openFuseFile(fs, "/input", { flag: "r", resolved })).rejects.toMatchObject({ code: "EIO" });
  expect(release).toHaveBeenCalledTimes(operation === "open" ? 0 : 1);
  expect(forget).not.toHaveBeenCalled();
  await resolved.forget();
  await fs.destroy();
});

it("rejects creation and new traversal policies for a borrowed target", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new Uint8Array());
  const resolved = await resolveFusePath(fs, "/input");
  const open = vi.spyOn(fs, "open");
  try {
    for (const options of [
      { flag: "w" }, { flag: "r", access: "readwrite" },
      { flag: "r", root: fs.root }, { flag: "r", noFollow: true },
    ] as const) {
      await expect(openFuseFile(fs, "/input", { ...options, resolved })).rejects.toMatchObject({ code: "EINVAL" });
    }
    expect(open).not.toHaveBeenCalled();
  } finally { await resolved.forget(); await fs.destroy(); }
});
