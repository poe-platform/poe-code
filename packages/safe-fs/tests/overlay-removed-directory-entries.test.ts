import { expect, onTestFinished, test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { resolveFusePath, statFusePath } from "../src/fs/fuse-runtime.js";
import { createNodeFsBridge } from "../src/node/index.js";

for (const layer of ["lower", "upper", "merged"] as const) {
  for (const composition of ["overlay", "scoped", "quota"] as const) {
    test.each([false, true])(
      `${composition} ${layer} removed directory stays empty after pathname reuse (renamed: %s)`, async renamed => {
        const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
        const overlay = createOverlayFuseFileSystem({ upper, lower });
        const fs = composition === "scoped" ? scopeFuseFileSystem(overlay, () => {}, new AbortController().signal)
          : composition === "quota" ? createQuotaFuseFileSystem(overlay, { maxBytes: 1048576 }) : overlay;
        onTestFinished(async () => {
          if (fs !== overlay) await fs.destroy();
          await overlay.destroy(); await upper.destroy(); await lower.destroy();
        });
        const lowerBridge = createNodeFsBridge(lower), bridge = createNodeFsBridge(fs);
        if (layer !== "upper") await lowerBridge.mkdir("/a/sub", { recursive: true });
        if (layer !== "lower") await createNodeFsBridge(upper).mkdir("/a/sub", { recursive: true });
        const lowerBefore = layer !== "upper" ? await statFusePath(lower, "/a") : undefined;
        const retained = await resolveFusePath(fs, "/a");
        try {
          if (renamed) await bridge.rename("/a", "/moved");
          await bridge.rm(renamed ? "/moved" : "/a", { recursive: true });
          expect(await bridge.readdir("/")).toEqual([]);
          for (const reused of [undefined, "/moved", "/a"]) {
            if (reused) {
              await bridge.mkdir(`${reused}/new`, { recursive: true });
              expect(await bridge.readdir(reused)).toEqual(["new"]);
              const recreated = await resolveFusePath(fs, reused);
              try { expect(recreated.ino).not.toBe(retained.ino); }
              finally { await recreated.forget(); }
            }
            expect((await fs.getattr(retained.ino)).nlink).toBe(0n);
            const dh = await fs.opendir(retained.ino);
            try {
              expect(await fs.readdir(retained.ino, dh, 0n, 10)).toEqual({ entries: [], eof: true });
            } finally { await fs.releasedir(retained.ino, dh); }
            await expect(fs.lookup(retained.ino, new TextEncoder().encode("sub"))).rejects.toMatchObject({ code: "ENOENT" });
          }
          if (lowerBefore) {
            expect(await lowerBridge.readdir("/a")).toEqual(["sub"]);
            expect(await statFusePath(lower, "/a")).toEqual(lowerBefore);
          }
        } finally { await retained.forget(); }
      }
    );
  }
}
