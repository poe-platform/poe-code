import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { readFuseFile, resolveFusePath, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { toByteSource } from "../src/contracts/io.js";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { MockDav } from "./migration/fs/webdav/mock.js";
const bytes = (value: string) => new TextEncoder().encode(value);
function own(fs = createMemoryFuseFileSystem()) { onTestFinished(() => fs.destroy()); return fs; }

it("memory supports native write modes and reports directory publication authority", async () => {
  const fs = own();
  expect(await fs.getattr(fs.root)).toMatchObject({ type: "directory", atomicPublication: true, anonymousFiles: true });
  await mkdirFusePath(fs, "/dir");
  await writeFuseFile(fs, "/dir/file", bytes("a"), { flag: "wx" });
  await expect(writeFuseFile(fs, "/dir/file", bytes("x"), { flag: "wx" })).rejects.toMatchObject({ code: "EEXIST" });
  await writeFuseFile(fs, "/dir/file", bytes("b"), { flag: "a" });
  expect(await readFuseFile(fs, "/dir/file")).toEqual(bytes("ab"));
});

it("readonly preserves link inspection and rejects native mutation routes", async () => {
  const backing = own();
  await symlinkFusePath(backing, "/target", "/link");
  const fs = own(createReadOnlyFuseFileSystem(backing));
  const link = await resolveFusePath(fs, "/link", { followFinal: false });
  try { expect(await fs.readlink(link.ino)).toEqual(bytes("/target")); }
  finally { await link.forget(); }
  for (const flag of ["w", "wx", "a", "ax"] as const) await expect(writeFuseFile(fs, "/new", bytes("x"), { flag })).rejects.toMatchObject({ code: "EROFS" });
  await expect(mkdirFusePath(fs, "/dir")).rejects.toMatchObject({ code: "EROFS" });
  await expect(fs.publish!(fs.root, bytes("new"), toByteSource("x"), { expected: null })).rejects.toMatchObject({ code: "EROFS" });
});

it("overlay preserves a readonly upper policy through direct and conditional writes", async () => {
  const lower = own(), upper = own(createReadOnlyFuseFileSystem(own()));
  await writeFuseFile(lower, "/file", bytes("old"));
  const fs = own(createOverlayFuseFileSystem({ lower, upper }));
  await expect(writeFuseFile(fs, "/file", bytes("new"))).rejects.toMatchObject({ code: "EROFS" });
  await expect(fs.publish!(fs.root, bytes("new"), toByteSource("x"), { expected: null })).rejects.toMatchObject({ code: "EROFS" });
  expect(await readFuseFile(lower, "/file")).toEqual(bytes("old"));
});

it("heterogeneous mounts enforce the selected route through quota and readonly views", async () => {
  const root = own(), restricted = own(createReadOnlyFuseFileSystem(own()));
  const mount = own(createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/restricted", core: restricted, readOnly: false }]));
  const quota = own(createQuotaFuseFileSystem(mount, { maxBytes: 64 }));
  await writeFuseFile(quota, "/new", bytes("x"));
  await expect(writeFuseFile(quota, "/restricted/new", bytes("x"))).rejects.toMatchObject({ code: "EROFS" });
  await expect(writeFuseFile(own(createReadOnlyFuseFileSystem(mount)), "/other", bytes("x"))).rejects.toMatchObject({ code: "EROFS" });
  await expect(statFusePath(root, "/other")).rejects.toMatchObject({ code: "ENOENT" });
});

it("native publication remains usable without an incremental write primitive", async () => {
  const backing = own();
  delete backing.write;
  const fs = own(createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]));
  const published = await fs.publish!(fs.root, bytes("file"), toByteSource("content"), { expected: null });
  await fs.forget(published.ino, 1);
  await expect(fs.publish!(fs.root, bytes("file"), toByteSource("replacement"), { expected: null })).rejects.toMatchObject({ code: "EEXIST" });
  expect(await readFuseFile(backing, "/file")).toEqual(bytes("content"));
});

it("quota preserves incremental streaming and append while enforcing its storage ceiling", async () => {
  const backing = own(), fs = own(createQuotaFuseFileSystem(backing, { maxBytes: 4 }));
  await writeFuseFile(fs, "/file", (async function* () { yield bytes("a"); yield bytes("b"); })());
  await writeFuseFile(fs, "/file", bytes("cd"), { flag: "a" });
  await expect(writeFuseFile(fs, "/file", bytes("e"), { flag: "a" })).rejects.toMatchObject({ code: "ENOSPC" });
  expect(await readFuseFile(backing, "/file")).toEqual(bytes("abcd"));
});

it("missing append support is refused instead of emulated with a racy read/write", async () => {
  const backing = own();
  await writeFuseFile(backing, "/file", bytes("old"));
  delete backing.append;
  const views: FuseFileSystem[] = [backing, own(createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])),
    own(createOverlayFuseFileSystem({ upper: backing, lower: own() })), own(createQuotaFuseFileSystem(backing, { maxBytes: 64 }))];
  for (const fs of views) await expect(writeFuseFile(fs, "/file", bytes("new"), { flag: "a" })).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(await readFuseFile(backing, "/file")).toEqual(bytes("old"));
});

it("S3 refuses conditional publication and configured rename without claiming unavailable authority", async () => {
  const transport = new MockS3Client({ buckets: ["bucket"] });
  Object.defineProperty(transport, "capabilities", { value: {} });
  const fs = own(createS3FuseFileSystem({ bucket: "bucket", transport, allowNonAtomicRename: false }));
  await expect(fs.publish!(fs.root, bytes("file"), toByteSource("x"), { expected: null })).rejects.toMatchObject({ code: "ENOTSUP" });
  await expect(fs.rename!(fs.root, bytes("source"), fs.root, bytes("target"))).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(transport.requests).toHaveLength(0);
});

it("WebDAV refuses safe empty-directory removal without its atomic host binding", async () => {
  const mock = new MockDav();
  mock.files.set("/directory", null);
  const fs = own(createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch: mock.fetch }));
  await expect(fs.rmdir!(fs.root, bytes("directory"))).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(mock.requests.map(({ init, headers }) => [init.method, headers.get("Depth")])).toEqual([
    ["PROPFIND", "0"],
    ["PROPFIND", "1"]
  ]);
  expect(mock.files.get("/directory")).toBeNull();
});
