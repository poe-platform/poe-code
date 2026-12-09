import { expect, test } from "vitest";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { mkdirFusePath, renameFusePath } from "../src/fs/fuse-path-mutations.js";
import { openFuseFile, readFuseFile, resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
const bytes = (text: string) => new TextEncoder().encode(text);

for (const wrapper of ["direct", "scope", "mount", "overlay", "device", "quota"] as const)
for (const method of ["write", "append"] as const)
for (const timing of ["before-call", "before-commit"] as const) test(`${wrapper} writable roots reject retained ${method} when parent moves ${timing}`, async () => {
  const backing = new MemoryFileSystem().fuse!;
  await mkdirFusePath(backing, "/allowed/sub", { recursive: true });
  await mkdirFusePath(backing, "/private");
  await writeFuseFile(backing, "/allowed/sub/file", bytes("original"));
  const lower = new MemoryFileSystem().fuse!;
  const view = wrapper === "scope" ? scopeFuseFileSystem(backing, () => {}, new AbortController().signal)
    : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
    : wrapper === "overlay" ? createOverlayFuseFileSystem(backing, lower, { whiteouts: new Set(), opaque: new Set(), hidden: new Set(), maxBufferBytes: 65536, mutate: (_options, action) => action() })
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

