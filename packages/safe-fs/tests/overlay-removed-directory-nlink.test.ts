import { expect, onTestFinished, test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { mkdirFusePath, renameFusePath, rmdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { resolveFusePath, statFusePath } from "../src/fs/fuse-runtime.js";

const bytes = (value: string) => new TextEncoder().encode(value);

for (const layer of ["lower", "upper", "merged"] as const) {
  for (const composition of ["overlay", "scoped", "quota"] as const) {
    test.each(["rmdir", "rmdir-receipt", "rename"] as const)(
      `${composition} ${layer} directory retains zero links after %s and pathname reuse`, async operation => {
        const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
        const overlay = createOverlayFuseFileSystem({ upper, lower });
        const fs = composition === "scoped" ? scopeFuseFileSystem(overlay, () => {}, new AbortController().signal)
          : composition === "quota" ? createQuotaFuseFileSystem(overlay, { maxBytes: 1048576 }) : overlay;
        onTestFinished(async () => {
          if (fs !== overlay) await fs.destroy();
          await overlay.destroy(); await upper.destroy(); await lower.destroy();
        });
        if (layer !== "upper") await mkdirFusePath(lower, "/gone");
        if (layer !== "lower") await mkdirFusePath(upper, "/gone");
        await mkdirFusePath(lower, "/source");
        const lowerBefore = layer !== "upper" ? await statFusePath(lower, "/gone") : undefined;
        const retained = await resolveFusePath(fs, "/gone");
        const dh = await fs.opendir(retained.ino);
        try {
          expect((await fs.getattr(retained.ino)).nlink).toBe(1n);
          if (operation === "rename") {
            const source = await resolveFusePath(fs, "/source");
            try {
              await renameFusePath(fs, "/source", "/gone");
              expect((await fs.getattr(source.ino)).nlink).toBe(1n);
            } finally { await source.forget(); }
          } else {
            const receipt = await fs.rmdir!(fs.root, bytes("gone"), { returnReceipt: operation === "rmdir-receipt" });
            if (operation === "rmdir-receipt") expect(receipt?.entry.nlink).toBe(0n);
          }
          expect((await fs.getattr(retained.ino)).nlink).toBe(0n);
          if (operation === "rename") await rmdirFusePath(fs, "/gone");
          await mkdirFusePath(fs, "/gone");
          const recreated = await resolveFusePath(fs, "/gone");
          try {
            expect(recreated.ino).not.toBe(retained.ino);
            expect(recreated.attr.nlink).toBe(1n);
            expect((await fs.getattr(retained.ino)).nlink).toBe(0n);
          } finally { await recreated.forget(); }
          if (lowerBefore) expect(await statFusePath(lower, "/gone")).toEqual(lowerBefore);
        } finally {
          await retained.forget();
          await fs.releasedir(retained.ino, dh);
        }
        await expect(fs.getattr(retained.ino)).rejects.toMatchObject({ code: "EBADF" });
      }
    );
  }
}

test("failed directory removal and replacement preserve linked metadata", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ upper, lower });
  onTestFinished(async () => { await fs.destroy(); await upper.destroy(); await lower.destroy(); });
  await mkdirFusePath(lower, "/gone/child", { recursive: true });
  await mkdirFusePath(lower, "/source");
  const retained = await resolveFusePath(fs, "/gone");
  try {
    await expect(rmdirFusePath(fs, "/gone")).rejects.toMatchObject({ code: "ENOTEMPTY" });
    await expect(renameFusePath(fs, "/source", "/gone")).rejects.toMatchObject({ code: "ENOTEMPTY" });
    expect((await fs.getattr(retained.ino)).nlink).toBe(1n);
  } finally { await retained.forget(); }
});
