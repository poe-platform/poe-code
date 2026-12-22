import { expect, onTestFinished, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { mkdirFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { readlinkFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

test("readlink rejects known regular files and directories without another backend request", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  await mkdirFusePath(fs, "/directory");
  await symlinkFusePath(fs, "file", "/link");
  const readlink = vi.spyOn(fs, "readlink");
  const forget = vi.spyOn(fs, "forget");
  for (const path of ["/file", "/directory"]) {
    await expect(readlinkFusePath(fs, path)).rejects.toMatchObject({ code: "EINVAL" });
  }
  expect(readlink).not.toHaveBeenCalled();
  expect(forget).toHaveBeenCalledTimes(2);
  expect(await readlinkFusePath(fs, "/link")).toBe("file");
  expect(readlink).toHaveBeenCalledTimes(1);
  expect(forget).toHaveBeenCalledTimes(3);
});
