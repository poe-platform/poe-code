import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { mkdirFusePath, renameFusePath } from "../src/fs/fuse-path-mutations.js";
import { openFuseFile, readFuseFile, resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
const bytes = (text: string) => new TextEncoder().encode(text);

for (const wrapper of ["direct", "scope", "mount", "overlay", "device", "quota"] as const)
for (const method of ["write", "append"] as const)
for (const timing of ["before-call", "before-commit"] as const) test(`${wrapper} writable roots reject retained ${method} when parent moves ${timing}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/allowed/sub", { recursive: true });
  await mkdirFusePath(backing, "/private");
  await writeFuseFile(backing, "/allowed/sub/file", bytes("original"));
  const lower = createMemoryFuseFileSystem();
  const view = wrapper === "scope" ? scopeFuseFileSystem(backing, () => {}, new AbortController().signal)
    : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
    : wrapper === "overlay" ? createOverlayFuseFileSystem({ upper: backing, lower })
    : wrapper === "device" ? createDeviceFuseFileSystem(backing)
    : wrapper === "quota" ? createQuotaFuseFileSystem(backing, { maxBytes: 32 }) : backing;
  const root = await resolveFusePath(view, "/allowed");
  const scoped = scopeFuseFileSystem(view, () => {}, new AbortController().signal, { writableRoots: [{ ino: root.ino, ancestors: root.ancestors }] });
  const file = await openFuseFile(scoped, "/allowed/sub/file", { flag: "r", access: "readwrite" });
  let resume = () => {};
  let refused: Promise<unknown> | undefined;
  try {
    await scoped.write!(file.ino, file.fh, 0n, bytes("original"));
    await scoped.append!(file.ino, file.fh, new Uint8Array());
    const mutate = () => method === "write" ? scoped.write!(file.ino, file.fh, 0n, bytes("x")) : scoped.append!(file.ino, file.fh, bytes("x"));
    if (timing === "before-commit") {
      let enter!: () => void;
      const entered = new Promise<void>(resolve => { enter = resolve; });
      const gate = new Promise<void>(resolve => { resume = resolve; });
      if (method === "write") {
        const original = backing.write!;
        backing.write = async (...args) => { enter(); await gate; return original(...args); };
      } else {
        const original = backing.append!;
        backing.append = async (...args) => { enter(); await gate; return original(...args); };
      }
      refused = expect(mutate()).rejects.toMatchObject({ code: "EAGAIN" });
      await entered;
    }
    await renameFusePath(backing, "/allowed/sub", "/private/sub");
    await expect(scoped.open(file.ino, { access: "write" })).rejects.toMatchObject({ code: "EAGAIN" });
    if (timing === "before-call") refused = expect(mutate()).rejects.toMatchObject({ code: "EAGAIN" });
    resume(); await refused;
    expect(await readFuseFile(backing, "/private/sub/file")).toEqual(bytes("original"));
  } finally { resume(); await refused; await file.release(); await scoped.destroy(); await root.forget(); if (view !== backing) await view.destroy(); await backing.destroy(); await lower.destroy(); }
});

for (const profile of ["s3", "webdav", "private-publication"] as const) test(`${profile} rejects unsupported open and handle guards before effects`, async () => {
  const { createS3FuseFileSystem, MockS3Client } = await import("../src/fs/s3/index.js");
  const { createWebDavFuseFileSystem } = await import("../src/fs/webdav/webdav.js");
  const { MockDav } = await import("./migration/fs/webdav/mock.js");
  const { objectPublicationFixture } = await import("./helpers/object-publication.js");
  const fs = profile === "s3" ? createS3FuseFileSystem({ bucket: "test", transport: new MockS3Client({ buckets: ["test"] }) })
    : profile === "webdav" ? createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: new MockDav().fetch })
    : (await objectPublicationFixture(false, 8)).fs;
  await writeFuseFile(fs, "/file", bytes("original"));
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  const controls = { ancestors: [{ parent: fs.root, name: bytes("file"), ino: file.ino }] };
  try {
    await expect(async () => fs.open(file.ino, { access: "write", ...controls })).rejects.toMatchObject({ code: "ENOTSUP" });
    await expect(async () => fs.write!(file.ino, file.fh, 0n, bytes("new"), controls)).rejects.toMatchObject({ code: "ENOTSUP" });
    await expect(async () => fs.append!(file.ino, file.fh, bytes("new"), controls)).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(await readFuseFile(fs, "/file", { maxBytes: 8 })).toEqual(bytes("original"));
  } finally { await file.release(); await fs.destroy(); }
});
