import { expect, onTestFinished, test } from "vitest";
import type { FuseFileSystem } from "../../../../../../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../../../../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../../../../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../../../../../../src/fs/readonly/index.js";
import { MockS3Client, S3ServiceError, createS3FuseFileSystem, createS3Transport } from "../../../../../../src/fs/s3/index.js";
import type { S3Transport } from "../../../../../../src/fs/s3/transport.js";
import { createWebDavFuseFileSystem } from "../../../../../../src/fs/webdav/index.js";
import { compareFuseInodes } from "../../../../../../src/fs/fuse-identity.js";
import { readFuseFile, resolveFusePath, writeFuseFile } from "../../../../../../src/fs/fuse-runtime.js";
import { Shell } from "../../../../../../../safe-bash/src/shell/shell.js";
import { MockDav } from "../../../webdav/mock.js";

const bytes = (value: string) => new TextEncoder().encode(value);
function own(fs: FuseFileSystem) { onTestFinished(() => fs.destroy()); return fs; }

// Comparisons retain both entries for the full operation; no pathname or
// metadata tuple is accepted as an identity proof.
async function compare(left: FuseFileSystem, leftPath: string, right: FuseFileSystem, rightPath: string) {
  const source = await resolveFusePath(left, leftPath);
  try {
    const target = await resolveFusePath(right, rightPath);
    try { return await compareFuseInodes(left, source.ino, right, target.ino, {}); }
    finally { await target.forget(); }
  } finally { await source.forget(); }
}

test("S3 aliases within one native owner compare through mount and readonly views without reading content", async () => {
  const store = new MockS3Client({ buckets: ["bucket"] });
  const fs = own(createS3FuseFileSystem({ transport: store, bucket: "bucket" }));
  await writeFuseFile(fs, "/source", bytes("source"));
  await writeFuseFile(fs, "/target", bytes("target"));
  const readonly = own(createReadOnlyFuseFileSystem(fs));
  const mount = own(createMountFuseFileSystem([{ path: "/", core: fs, readOnly: false }, { path: "/alias", core: readonly, readOnly: false }]));
  const start = store.requests.length;
  expect(await compare(mount, "/source", mount, "/alias/source")).toBe(true);
  expect(await compare(mount, "/source", mount, "/alias/target")).toBe(false);
  expect(store.requests.slice(start).every(request => ["headObject", "listObjectsV2"].includes(request.operation))).toBe(true);
});

for (const shared of [false, true]) test(`independent S3 providers prove ${shared ? "shared" : "separate"} owned object identity`, async () => {
  const firstStore = new MockS3Client({ buckets: ["bucket"] });
  const secondStore = shared ? firstStore : new MockS3Client({ buckets: ["bucket"] });
  const first = own(createS3FuseFileSystem({ transport: firstStore, bucket: "bucket" }));
  const second = own(createS3FuseFileSystem({ transport: secondStore, bucket: "bucket" }));
  await writeFuseFile(first, "/source", bytes("source"));
  if (!shared) await writeFuseFile(second, "/source", bytes("source"));
  const firstStart = firstStore.requests.length, secondStart = secondStore.requests.length;
  expect(await compare(first, "/source", second, "/source")).toBe(shared);
  expect(await compare(second, "/source", first, "/source")).toBe(shared);
  expect([...firstStore.requests.slice(firstStart), ...secondStore.requests.slice(secondStart)]
    .every(request => ["headObject", "listObjectsV2"].includes(request.operation))).toBe(true);
});

for (const code of ["NoSuchKey", "AccessDenied", "InternalError"] as const) test(`S3 ${code} during inode acquisition propagates before content operations`, async () => {
  let armed = false;
  const store = new MockS3Client({ buckets: ["bucket"], authorize: request => {
    if (armed && request.operation === "headObject") throw new S3ServiceError(code, code === "NoSuchKey" ? 404 : code === "AccessDenied" ? 403 : 500);
  } });
  const fs = own(createS3FuseFileSystem({ transport: store, bucket: "bucket" }));
  await writeFuseFile(fs, "/source", bytes("source"));
  const start = store.requests.length; armed = true;
  await expect(compare(fs, "/source", fs, "/source")).rejects.toMatchObject({ code: code === "NoSuchKey" ? "ENOENT" : code === "AccessDenied" ? "EACCES" : "EIO" });
  expect(store.requests.slice(start).every(request => ["headObject", "listObjectsV2"].includes(request.operation))).toBe(true);
});

test("S3 remapped content does not gain local inode authority from unrelated HEAD metadata", async () => {
  const memory = own(createMemoryFuseFileSystem());
  await writeFuseFile(memory, "/source", bytes("sentinel"));
  const store = new MockS3Client({ buckets: ["bucket"] });
  await store.putObject({ Bucket: "bucket", Key: "source", Body: bytes("sentinel") });
  const effects: string[] = [];
  const transport: S3Transport = {
    ...createS3Transport(store, store.capabilities),
    capabilities: { ...store.capabilities, streamingRead: false, streamingWrite: false },
    // An opaque response carries metadata without the store's private ownership proof.
    headObject: async (input, options) => ({ ...await store.headObject(input, options) }),
    getObject: async () => { effects.push("GET"); return { Body: await readFuseFile(memory, "/source") }; },
    putObject: async () => { effects.push("PUT"); await writeFuseFile(memory, "/source", bytes("damaged")); throw new S3ServiceError("InternalError", 500); },
  };
  const remote = own(createS3FuseFileSystem({ transport, bucket: "bucket" }));
  const mount = own(createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }, { path: "/remote", core: remote, readOnly: false }]));
  expect(await compare(mount, "/source", mount, "/remote/source")).toBeUndefined();
  expect(await compare(mount, "/remote/source", mount, "/source")).toBeUndefined();
  const shell = new Shell({ fs: mount });
  const result = await shell.exec("cp /source /remote/source");
  expect(result.exitCode).not.toBe(0);
  expect(effects).toEqual([]);
  expect(await readFuseFile(memory, "/source")).toEqual(bytes("sentinel"));
});

test("WebDAV native resource IDs compare cloned responses across hosts and rooted views", async () => {
  const store = new MockDav();
  store.files.set("/nested", null);
  store.files.set("/nested/source", bytes("source")); store.files.set("/nested/target", bytes("target"));
  const first = own(createWebDavFuseFileSystem({ baseUrl: "https://first.example/dav/", fetch: async (...args) => (await store.fetch(...args)).clone() }));
  const second = own(createWebDavFuseFileSystem({ baseUrl: "https://second.example/dav/nested/", fetch: async (...args) => (await store.fetch(...args)).clone() }));
  expect(await compare(first, "/nested/source", second, "/source")).toBe(true);
  expect(await compare(first, "/nested/source", second, "/target")).toBe(false);
  expect(store.requests.every(request => request.init.method === "PROPFIND")).toBe(true);
});

for (const reason of [false, null, new Error("identity cancelled")]) test(`WebDAV first-query cancellation prevents peer identity lookup: ${String(reason)}`, async () => {
  const store = new MockDav();
  store.files.set("/source", bytes("source")); store.files.set("/target", bytes("target"));
  const controller = new AbortController(); let identities = 0;
  const fs = own(createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async (url, init) => {
    const response = await store.fetch(url, init);
    if (String(init.body).includes("resource-id")) { identities++; controller.abort(reason); }
    return response.clone();
  } }));
  const source = await resolveFusePath(fs, "/source"), target = await resolveFusePath(fs, "/target");
  try {
    await expect(fs.sameInode!(source.ino, target.ino, { signal: controller.signal })).rejects.toBe(reason);
    expect(identities).toBe(1);
  } finally { await source.forget(); await target.forget(); }
});
