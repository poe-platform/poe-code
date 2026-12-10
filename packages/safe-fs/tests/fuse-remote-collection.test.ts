import { expect, it, vi } from "vitest";
import { collectBytes } from "../src/contracts/io.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { MockDav } from "./migration/fs/webdav/mock.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { openFuseFile, readFuseFile, readFuseFileStream, writeFuseFile } from "../src/fs/fuse-runtime.js";

for (const [provider, createBacking] of [
  ["s3", () => createS3FuseFileSystem({ bucket: "bucket", transport: new MockS3Client({ buckets: ["bucket"] }) })],
  ["webdav", () => createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: new MockDav().fetch })]
] as const) {
  it(`${provider} buffered readwrite handles support arbitrary positioned reads`, async () => {
    const fs = createBacking();
    try {
      const bytes = new TextEncoder().encode("whole object");
      await writeFuseFile(fs, "/file", bytes);
      const handle = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
      try {
        expect(await fs.fileInfo!(handle.ino, handle.fh)).toMatchObject({ seekable: true, wholeFile: true });
        expect(await fs.read(handle.ino, handle.fh, 1n, bytes.length)).toEqual(bytes.slice(1));
        expect(await fs.read(handle.ino, handle.fh, 0n, 3)).toEqual(bytes.slice(0, 3));
        expect(await fs.read(handle.ino, handle.fh, BigInt(bytes.length), 1)).toEqual(new Uint8Array());
      } finally { await handle.release(); }
    } finally { await fs.destroy(); }
  });

  it.each(["raw", "scope", "mount", "devices", "quota", "readonly"] as const)(`${provider} sequential handles preserve collection and ranges through %s`, async wrapper => {
    const backing = createBacking();
    const bytes = new TextEncoder().encode("whole object");
    await writeFuseFile(backing, "/file", bytes);
    const open = vi.spyOn(backing, "open");
    const openReadRange = vi.spyOn(backing, "openReadRange");
    const release = vi.spyOn(backing, "release");
    const fs = wrapper === "raw" ? backing : wrapper === "scope" ? scopeFuseFileSystem(backing, () => {}, new AbortController().signal)
      : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
      : wrapper === "devices" ? createDeviceFuseFileSystem(backing)
      : wrapper === "quota" ? createQuotaFuseFileSystem(backing, { maxBytes: 100 }) : createReadOnlyFuseFileSystem(backing);
    try {
      const handle = await openFuseFile(fs, "/file", { flag: "r" });
      try {
        expect(await fs.fileInfo!(handle.ino, handle.fh)).toMatchObject({ seekable: false, wholeFile: true });
        await expect(fs.read(handle.ino, handle.fh, 1n, 3)).rejects.toMatchObject({ code: "ESPIPE" });
        expect(await fs.read(handle.ino, handle.fh, 0n, 3)).toEqual(bytes.slice(0, 3));
        expect(await fs.read(handle.ino, handle.fh, 3n, 3)).toEqual(bytes.slice(3, 6));
        await expect(fs.read(handle.ino, handle.fh, 0n, 3)).rejects.toMatchObject({ code: "ESPIPE" });
      } finally { await handle.release(); }
      expect(await readFuseFile(fs, "/file")).toEqual(bytes);
      await expect(readFuseFile(fs, "/file", { maxBytes: bytes.length - 1 })).rejects.toMatchObject({ code: "EFBIG" });
      const stream = readFuseFileStream(fs, "/file", { chunkSize: 3 });
      try {
        expect((await stream.next()).value).toEqual(bytes.slice(0, 3));
        expect((await stream.next()).value).toEqual(bytes.slice(3, 6));
      } finally { await stream.return(undefined); }
      expect(await collectBytes(readFuseFileStream(fs, "/file", { start: 1, chunkSize: 3 }), { maxBytes: bytes.length - 1 })).toEqual(bytes.slice(1));
      expect(await collectBytes(readFuseFileStream(fs, "/file", { start: 1, endExclusive: 5, chunkSize: 2 }), { maxBytes: 4 })).toEqual(bytes.slice(1, 5));
      expect(release).toHaveBeenCalledTimes(open.mock.calls.length + openReadRange.mock.calls.length);
    } finally { await fs.destroy(); await backing.destroy(); }
  });
}
