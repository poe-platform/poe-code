import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, symlinkFusePath, writeFuseFile } from "@poe-platform/safe-fs/core";
import { makeFsModule } from "./fs.js";

it("uses shared traversal and applies the guest symlink budget before writes", async () => {
  const core = createMemoryFuseFileSystem();
  await writeFuseFile(core, "/target", new Uint8Array());
  for (let index = 0; index < 35; index++)
    await symlinkFusePath(core, index === 34 ? "/target" : `/l${index + 1}`, `/l${index}`);
  const write = vi.spyOn(core, "write");
  await expect(makeFsModule({ adapter: core, root: "/" }).writeFile("/l0", "ok")).resolves.toBeUndefined();
  expect(write).toHaveBeenCalledOnce();
  await expect(makeFsModule({ adapter: core, root: "/", maxSymlinkFollows: 32 }).writeFile("/l0", "ok"))
    .rejects.toMatchObject({ code: "ELOOP" });
  expect(write).toHaveBeenCalledOnce();
});

it("rejects cycles through the shared native traversal", async () => {
  const core = createMemoryFuseFileSystem();
  await symlinkFusePath(core, "/second", "/first");
  await symlinkFusePath(core, "/first", "/second");
  await expect(makeFsModule({ adapter: core }).readFile("/first", "utf8"))
    .rejects.toMatchObject({ code: "ELOOP" });
});
