import { expect, it, vi } from "vitest";
import { createS3FuseFileSystem } from "@poe-code/safe-fs";
import { MockS3Client } from "@poe-code/safe-fs";
import { mkdirFusePath } from "@poe-code/safe-fs";
import { statFusePath } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/shell.js";
import { findCommands } from "safe-bash-command-find";


it("find refuses the S3 snapshot-removal profile before deleting a directory", async () => {
  const storage = createS3FuseFileSystem({ transport: new MockS3Client({ buckets: ["test"] }), bucket: "test" });
  const shell = new Shell({ fs: storage }).use(findCommands());
  try {
    await mkdirFusePath(storage, "/empty");
    expect(await statFusePath(storage, "/")).toMatchObject({ snapshotRmdir: true });
    const remove = vi.spyOn(storage, "rmdir");
    const result = await shell.exec("find /empty -delete");
    expect(result.exitCode).toBe(1);
    expect(remove).not.toHaveBeenCalled();
    expect((await statFusePath(storage, "/empty")).type).toBe("directory");
  } finally { await shell.dispose(); await storage.destroy(); }
});
