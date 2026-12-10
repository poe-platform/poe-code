import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createS3FuseFileSystem } from "@poe-code/safe-fs";
import { MockS3Client } from "@poe-code/safe-fs";
import { createMountFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath } from "@poe-code/safe-fs";
import { statFusePath } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/shell.js";
import { findCommands } from "safe-bash-command-find";


it("find refuses snapshot directory removal before delegating while strict paths still work", async () => {
  const storage = createS3FuseFileSystem({ transport: new MockS3Client({ buckets: ["test"] }), bucket: "test" });
  const strict = createMemoryFuseFileSystem();
  await mkdirFusePath(storage, "/empty");
  await mkdirFusePath(strict, "/empty");
  const mount = createMountFuseFileSystem([
    { path: "/", core: strict, readOnly: false },
    { path: "/remote", core: storage, readOnly: false }
  ]);
  const remove = vi.spyOn(storage, "rmdir");
  const shell = new Shell({ fs: mount }).use(findCommands());
  try {
    const refused = await shell.exec("find /remote/empty -delete");
    expect(refused.exitCode).toBe(1);
    expect(remove).not.toHaveBeenCalled();
    expect((await statFusePath(storage, "/empty")).type).toBe("directory");
    const deleted = await shell.exec("find /empty -delete");
    expect(deleted.exitCode, deleted.stderr).toBe(0);
    await expect(statFusePath(strict, "/empty")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await shell.dispose(); await mount.destroy(); await storage.destroy(); await strict.destroy(); }
});
