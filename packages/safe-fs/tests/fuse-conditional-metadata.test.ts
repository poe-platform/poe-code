import { expect, test } from "vitest";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { ReadOnlyFileSystem } from "../src/fs/readonly/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { resolveFusePath, writeFuseFile, readFuseFile, statFusePath } from "../src/fs/fuse-runtime.js";
import { fuseCommitGuard } from "../src/fs/fuse-atomic.js";

test("metadata mutation keeps its admitted cancellation signal through a commit callback", async () => {
  const fs = new MemoryFileSystem().fuse!, controller = new AbortController();
  await writeFuseFile(fs, "/file", Uint8Array.of(17), { mode: 0o640 });
  const file = await resolveFusePath(fs, "/file");
  const controls = { signal: controller.signal, [fuseCommitGuard]() { controller.abort(false); controls.signal = new AbortController().signal; } };
  try {
    await expect(fs.setattr!(file.ino, { mode: 0o777 }, undefined, controls)).rejects.toBe(false);
    expect((await fs.getattr(file.ino)).mode! & 0o777).toBe(0o640);
  } finally { await file.forget(); await fs.destroy(); }
});

test("guarded overlay copy-up reads its read-only lower without granting mutation", async () => {
  const backend = new MemoryFileSystem(), backing = backend.fuse!, upper = new MemoryFileSystem().fuse!;
  await writeFuseFile(backing, "/file", Uint8Array.of(17), { mode: 0o640 });
  const lower = new ReadOnlyFileSystem(backend).fuse!;
  const fs = createOverlayFuseFileSystem(upper, lower, { whiteouts: new Set(), opaque: new Set(), hidden: new Set(), maxBufferBytes: 65536, mutate: (_options, action) => action() });
  const file = await resolveFusePath(fs, "/file");
  try {
    await fs.setattr!(file.ino, { mode: 0o600 }, undefined, { expected: file.attr.revision!, ancestors: file.ancestors });
    expect((await statFusePath(fs, "/file")).mode! & 0o777).toBe(0o600);
    expect((await statFusePath(backing, "/file")).mode! & 0o777).toBe(0o640);
    expect(await readFuseFile(fs, "/file")).toEqual(Uint8Array.of(17));
  } finally { await file.forget(); await fs.destroy(); await lower.destroy(); await backing.destroy(); await upper.destroy(); }
});

for (const path of ["/", "/prefix", "/prefix/mounted"]) test(`native mount metadata protects namespace boundary ${path}`, async () => {
  const backing = new MemoryFileSystem().fuse!, root = new MemoryFileSystem().fuse!;
  const fs = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/prefix/mounted", core: backing, readOnly: false }]);
  const entry = await resolveFusePath(fs, path), before = await fs.getattr(entry.ino);
  try {
    await expect(fs.setattr!(entry.ino, { mode: 0o700 }, undefined, { expected: entry.attr.revision!, ancestors: entry.ancestors })).rejects.toMatchObject({ code: "EBUSY" });
    expect((await fs.getattr(entry.ino)).mode).toBe(before.mode);
  } finally { await entry.forget(); await fs.destroy(); await backing.destroy(); await root.destroy(); }
});
