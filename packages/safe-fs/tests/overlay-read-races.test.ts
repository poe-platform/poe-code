import type { FuseInode, FuseOpenOptions } from "../src/contracts/fuse.js";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { mkdirFusePath, renameFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { openFuseFile, readFuseFile, readFuseFileStream, writeFuseFile } from "../src/fs/fuse-runtime.js";

const encode = (value: string) => new TextEncoder().encode(value);

describe("overlay read admission", () => {
  for (const kind of ["buffered", "retained", "streaming"] as const) {
    for (const replacement of ["symlink", "directory"] as const) {
      for (const timing of ["before", "after"] as const) {
        it(`retains public authority through ${replacement} swaps ${timing} ${kind} acquisition`, async () => {
          const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
          const overlay = createOverlayFuseFileSystem({ upper, lower });
          onTestFinished(async () => { await overlay.destroy(); await lower.destroy(); await upper.destroy(); });
          for (const fs of [upper, lower]) await mkdirFusePath(fs, "/secret");
          await writeFuseFile(upper, "/secret/file", encode("visible-upper"));
          await writeFuseFile(lower, "/secret/file", encode("HIDDEN-LOWER-SECRET"));
          await mkdirFusePath(lower, "/public");
          await writeFuseFile(lower, "/public/file", encode("public-lower"));
          let swapped = false;
          const acquisition = kind === "retained" ? "open" : "openSnapshot";
          const open = lower[acquisition]!.bind(lower);
          vi.spyOn(lower, acquisition).mockImplementation(async (ino: FuseInode, options?: FuseOpenOptions) => {
            if (swapped) return open(ino, options);
            swapped = true;
            const acquired = timing === "after" ? await open(ino, options) : undefined;
            await renameFusePath(lower, "/public", "/old-public");
            if (replacement === "symlink") await symlinkFusePath(lower, "/secret", "/public");
            else {
              await mkdirFusePath(lower, "/public");
              await writeFuseFile(lower, "/public/file", encode("HIDDEN-LOWER-SECRET"));
            }
            return acquired ?? open(ino, options);
          });
          if (kind === "buffered") expect(await readFuseFile(overlay, "/public/file")).toEqual(encode("public-lower"));
          else if (kind === "retained") {
            const handle = await openFuseFile(overlay, "/public/file", { flag: "r" });
            try { expect(await overlay.read(handle.ino, handle.fh, 0n, 100)).toEqual(encode("public-lower")); }
            finally { await handle.release(); }
          } else {
            const chunks = [];
            for await (const chunk of readFuseFileStream(overlay, "/public/file")) chunks.push(chunk);
            expect(Buffer.concat(chunks)).toEqual(Buffer.from("public-lower"));
          }
          expect(swapped).toBe(true);
        });
      }
    }
  }
});
