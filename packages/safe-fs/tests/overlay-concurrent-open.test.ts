import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { mkdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { openFuseFile, readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (text: string) => new TextEncoder().encode(text);

for (const wrapper of ["direct", "scoped", "quota"] as const) {
  for (const path of ["/file", "/nested/file"]) {
    test.each([2, 3, 16])(`${wrapper} overlay opens ${path} concurrently through %i writable handles`, async count => {
      const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
      await mkdirFusePath(lower, "/nested");
      await writeFuseFile(lower, path, bytes("abc"));
      const publish = vi.spyOn(upper, "publish");
      const overlay = createOverlayFuseFileSystem({ lower, upper });
      const fs = wrapper === "scoped" ? scopeFuseFileSystem(overlay, () => {}, new AbortController().signal)
        : wrapper === "quota" ? createQuotaFuseFileSystem(overlay, { maxBytes: 1024 }) : overlay;
      const results = await Promise.allSettled(Array.from({ length: count }, () =>
        openFuseFile(fs, path, { flag: "r", access: "readwrite" })));
      const handles = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
      try {
        expect(results.filter(result => result.status === "rejected")).toEqual([]);
        expect(handles).toHaveLength(count);
        expect(new Set(handles.map(handle => handle.ino)).size).toBe(1);
        expect(publish).toHaveBeenCalledTimes(1);
        for (const handle of handles) expect(await fs.read(handle.ino, handle.fh, 0n, 3)).toEqual(bytes("abc"));
        await fs.write!(handles[0]!.ino, handles[0]!.fh, 1n, bytes("Z"));
        for (const handle of handles) expect(await fs.read(handle.ino, handle.fh, 0n, 3)).toEqual(bytes("aZc"));
        expect(await readFuseFile(fs, path)).toEqual(bytes("aZc"));
        expect(await readFuseFile(upper, path)).toEqual(bytes("aZc"));
        expect(await readFuseFile(lower, path)).toEqual(bytes("abc"));
      } finally {
        for (const handle of handles) await handle.release();
        if (fs !== overlay) await fs.destroy();
        await overlay.destroy();
        await upper.destroy();
        await lower.destroy();
      }
    });
  }
}
