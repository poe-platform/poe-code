import { expect, it } from "vitest";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { MockDav } from "./migration/fs/webdav/mock.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { readFuseFile, readFuseFileStream, writeFuseFile } from "../src/fs/fuse-runtime.js";

for (const [provider, createBacking] of [
  ["s3", () => createS3FuseFileSystem({ bucket: "bucket", transport: new MockS3Client({ buckets: ["bucket"] }) })],
  ["webdav", () => createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: new MockDav().fetch })]
] as const) {
  it.each(["raw", "scope", "mount", "devices", "quota", "readonly"] as const)(`${provider} whole-file collection survives %s without implying seekability`, async wrapper => {
    const backing = createBacking();
    const bytes = new TextEncoder().encode("whole object");
    await writeFuseFile(backing, "/file", bytes);
    const fs = wrapper === "raw" ? backing : wrapper === "scope" ? scopeFuseFileSystem(backing, () => {}, new AbortController().signal)
      : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
      : wrapper === "devices" ? createDeviceFuseFileSystem(backing)
      : wrapper === "quota" ? createQuotaFuseFileSystem(backing, { maxBytes: 100 }) : createReadOnlyFuseFileSystem(backing);
    try {
      expect(await readFuseFile(fs, "/file")).toEqual(bytes);
      await expect(readFuseFile(fs, "/file", { maxBytes: bytes.length - 1 })).rejects.toMatchObject({ code: "EFBIG" });
      const stream = readFuseFileStream(fs, "/file", { chunkSize: 3 });
      expect((await stream.next()).value).toEqual(bytes.slice(0, 3));
      await stream.return(undefined);
      await expect(readFuseFileStream(fs, "/file", { start: 1 }).next()).rejects.toMatchObject({ code: "ESPIPE" });
    } finally { await fs.destroy(); await backing.destroy(); }
  });
}
