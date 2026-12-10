import assert from "node:assert/strict";
import { test } from "vitest";
import type { FuseRevision } from "../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { createS3NamespaceFileSystem } from "../src/fs/s3/namespace.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { writeFuseFile } from "../src/fs/fuse-runtime.js";
import { MockDav } from "./migration/fs/webdav/mock.js";
import { objectPublicationFixture } from "./helpers/object-publication.js";

const bytes = (value: string) => new TextEncoder().encode(value);

test("S3 guarded metadata selects the pinned generation and rejects a dirty private image", async () => {
  const fs = createS3FuseFileSystem({ transport: new MockS3Client({ buckets: ["bucket"] }), bucket: "bucket" });
  try {
    await writeFuseFile(fs, "/file", bytes("before"));
    const file = await fs.lookup(fs.root, bytes("file"));
    const reader = await fs.open(file.ino), writer = await fs.open(file.ino, { access: "readwrite" });
    const before = await fs.getattr(file.ino, reader);
    assert.ok(before.revision);
    await fs.write!(file.ino, writer, 0n, bytes("after!"));
    await assert.rejects(fs.getattr(file.ino, writer, { expected: before.revision }), { code: "ENOTSUP" });
    await fs.flush!(file.ino, writer);
    await assert.rejects(fs.getattr(file.ino, writer, { expected: before.revision }), { code: "EAGAIN" });
    await assert.rejects(fs.getattr(file.ino, undefined, { expected: before.revision }), { code: "EAGAIN" });
    assert.equal((await fs.getattr(file.ino, reader, { expected: before.revision })).size, 6n);
    await fs.unlink!(fs.root, bytes("file"));
    await fs.forget(file.ino, 1);
    assert.equal((await fs.getattr(file.ino, reader, { expected: before.revision })).size, 6n);
    await assert.rejects(fs.getattr(file.ino, reader, { expected: {} as FuseRevision }), { code: "EAGAIN" });
  } finally { await fs.destroy(); }
});

test("WebDAV guarded metadata keeps a retained response separate from refreshed live metadata", async () => {
  const server = new MockDav();
  server.files.set("/file", bytes("before"));
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: server.fetch });
  try {
    const file = await fs.lookup(fs.root, bytes("file")), reader = await fs.open(file.ino);
    const before = await fs.getattr(file.ino, reader);
    assert.ok(before.revision);
    server.files.set("/file", bytes("after!"));
    const current = await fs.lookup(fs.root, bytes("file"));
    await assert.rejects(fs.getattr(current.ino, undefined, { expected: before.revision }), { code: "EAGAIN" });
    assert.equal((await fs.getattr(file.ino, reader, { expected: before.revision })).size, 6n);
    await assert.rejects(fs.getattr(file.ino, reader, { expected: {} as FuseRevision }), { code: "EAGAIN" });
    await assert.rejects(fs.getattr(fs.root, undefined, { expected: before.revision }), { code: "ENOTSUP" });
  } finally { await fs.destroy(); }
});

test("S3 namespace guarded metadata refreshes live files and retains anonymous generations", async () => {
  const options = { client: new MockS3Client({ buckets: ["bucket"] }), bucket: "bucket", key: "manifest" };
  const fs = await createS3NamespaceFileSystem(options), peer = await createS3NamespaceFileSystem(options);
  try {
    await writeFuseFile(fs, "/file", bytes("before"));
    const file = await fs.lookup(fs.root, bytes("file"));
    assert.ok(file.attr.revision);
    const same = await peer.lookup(peer.root, bytes("file"));
    const writer = await peer.open(same.ino, { access: "readwrite" });
    await peer.write!(same.ino, writer, 0n, bytes("after!"));
    await assert.rejects(fs.getattr(file.ino, undefined, { expected: file.attr.revision }), { code: "EAGAIN" });
    const anonymous = await fs.createAnonymous!(fs.root, 0o600);
    assert.ok(anonymous.attr.revision);
    await fs.forget(anonymous.ino, 1);
    assert.equal((await fs.getattr(anonymous.ino, anonymous.fh, { expected: anonymous.attr.revision })).nlink, 0n);
    await fs.write!(anonymous.ino, anonymous.fh, 0n, bytes("changed"));
    await assert.rejects(fs.getattr(anonymous.ino, anonymous.fh, { expected: anonymous.attr.revision }), { code: "EAGAIN" });
  } finally { await fs.destroy(); await peer.destroy(); }
});

test("object publication guards the private retained generation rather than the live inode", async () => {
  const { fs } = await objectPublicationFixture(true);
  const file = await fs.lookup(fs.root, bytes("file"));
  const reader = await fs.open(file.ino), writer = await fs.open(file.ino, { access: "readwrite" });
  const before = await fs.getattr(file.ino, reader);
  assert.ok(before.revision);
  await fs.write!(file.ino, writer, 0n, bytes("modified"));
  await assert.rejects(fs.getattr(file.ino, writer, { expected: before.revision }), { code: "ENOTSUP" });
  await fs.flush!(file.ino, writer);
  await assert.rejects(fs.getattr(file.ino, writer, { expected: before.revision }), { code: "EAGAIN" });
  assert.equal((await fs.getattr(file.ino, reader, { expected: before.revision })).size, 8n);
  assert.deepEqual(await fs.read(file.ino, reader, 0n, 8), bytes("original"));
  await fs.unlink!(fs.root, bytes("file"));
  await fs.forget(file.ino, 1);
  assert.equal((await fs.getattr(file.ino, reader, { expected: before.revision })).size, 8n);
});

for (const wrapper of ["mount", "devices"] as const) test(`${wrapper} forwards guards to a retained backing handle`, async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]) : createDeviceFuseFileSystem(backing);
  try {
    await writeFuseFile(fs, "/file", bytes("before"));
    const file = await fs.lookup(fs.root, bytes("file")), fh = await fs.open(file.ino, { access: "readwrite" });
    const before = await fs.getattr(file.ino, fh);
    assert.ok(before.revision);
    await fs.unlink!(fs.root, bytes("file"));
    const unlinked = await fs.getattr(file.ino, fh);
    assert.ok(unlinked.revision);
    await fs.forget(file.ino, 1);
    assert.equal((await fs.getattr(file.ino, fh, { expected: unlinked.revision })).size, 6n);
    await fs.write!(file.ino, fh, 0n, bytes("after!"));
    await assert.rejects(fs.getattr(file.ino, fh, { expected: unlinked.revision }), { code: "EAGAIN" });
    await fs.release(file.ino, fh);
    await assert.rejects(fs.getattr(file.ino, fh, { expected: before.revision }), { code: "EBADF" });
  } finally { await fs.destroy(); }
});

test("virtual mount and device nodes reject unavailable exact observations", async () => {
  const backing = createMemoryFuseFileSystem();
  const mounted = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/virtual/files", core: backing, readOnly: false }]);
  const devices = createDeviceFuseFileSystem();
  try {
    const expected = {} as FuseRevision;
    const virtual = await mounted.lookup(mounted.root, bytes("virtual"));
    await assert.rejects(mounted.getattr(virtual.ino, undefined, { expected }), { code: "ENOTSUP" });
    await assert.rejects(devices.getattr(devices.root, undefined, { expected }), { code: "ENOTSUP" });
  } finally { await mounted.destroy(); await devices.destroy(); }
});
