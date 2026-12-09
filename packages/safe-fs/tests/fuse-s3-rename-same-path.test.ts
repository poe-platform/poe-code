import { expect, it } from "vitest";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { renameFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";

for (const existing of [false, true]) for (const noReplace of [false, true]) {
  it(`S3 same-path rename validates existence=${existing} and noReplace=${noReplace} without mutations`, async () => {
    const transport = new MockS3Client({ buckets: ["bucket"] });
    const fs = createS3FuseFileSystem({ bucket: "bucket", transport });
    try {
      if (existing) await writeFuseFile(fs, "/file", Uint8Array.of(1, 2));
      const start = transport.requests.length;
      const rename = renameFusePath(fs, "/file", "/file", { noReplace });
      if (!existing || noReplace) await expect(rename).rejects.toMatchObject({ code: existing ? "EEXIST" : "ENOENT" });
      else await rename;
      expect(transport.requests.slice(start).some(request => ["putObject", "copyObject", "deleteObject"].includes(request.operation))).toBe(false);
      if (existing) expect(await readFuseFile(fs, "/file", { maxBytes: 2 })).toEqual(Uint8Array.of(1, 2));
    } finally { await fs.destroy(); }
  });
}
