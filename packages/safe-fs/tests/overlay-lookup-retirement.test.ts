import assert from "node:assert/strict";
import { test } from "vitest";
import type { FuseInode } from "../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { mkdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (text: string) => new TextEncoder().encode(text);

for (const side of ["lower", "upper"] as const) {
  for (const keeper of ["child", "handle"] as const) {
    for (const outcome of ["success", "forget failure", ...(side === "lower" ? ["copy-up"] : [])]) {
      test(`overlay retains a ${side} lookup while its last ${keeper} retires: ${outcome}`, async () => {
        const backing = createMemoryFuseFileSystem(), other = createMemoryFuseFileSystem();
        if (keeper === "child") await mkdirFusePath(backing, "/entry");
        await writeFuseFile(backing, keeper === "child" ? "/entry/file" : "/entry", bytes("retained"));
        let otherRootLookups = 0;
        const otherLookup = other.lookup;
        other.lookup = (...args) => {
          if (args[0] === other.root) otherRootLookups++;
          return otherLookup(...args);
        };
        const scoped = scopeFuseFileSystem(backing, () => {}, new AbortController().signal);
        let entered!: () => void, resume!: () => void;
        const waiting = new Promise<void>(resolve => { entered = resolve; });
        const resumed = new Promise<void>(resolve => { resume = resolve; });
        const failure = new Error("duplicate forget failed");
        let pause = false;
        let target: FuseInode | undefined;
        let references = 0;
        const source = { ...scoped, async lookup(...args: Parameters<typeof scoped.lookup>) {
          const entry = await scoped.lookup(...args);
          if (args[0] === scoped.root) target ??= entry.ino;
          if (entry.ino === target) references++;
          return entry;
        }, async forget(ino: FuseInode, count: number) {
          if (pause && ino === target) {
            pause = false;
            entered();
            await resumed;
            await scoped.forget(ino, count);
            if (ino === target) references -= count;
            if (outcome === "forget failure") throw failure;
            return;
          }
          await scoped.forget(ino, count);
          if (ino === target) references -= count;
        } };
        const overlay = createOverlayFuseFileSystem(side === "lower"
          ? { lower: source, upper: other } : { lower: other, upper: source });
        try {
          const first = await overlay.lookup(overlay.root, bytes("entry"));
          const child = keeper === "child" ? await overlay.lookup(first.ino, bytes("file")) : undefined;
          const handle = keeper === "handle" ? await overlay.open(first.ino, { access: "read" }) : undefined;
          await overlay.forget(first.ino, 1);
          pause = true;
          const acquired = overlay.lookup(overlay.root, bytes("entry"));
          void acquired.catch(() => {});
          await Promise.race([waiting, acquired.then(() => { throw new Error("lookup did not reach duplicate forget"); })]);
          if (outcome === "copy-up") await overlay.setattr!(child?.ino ?? first.ino, { mode: 0o700 });
          if (child) await overlay.forget(child.ino, 1);
          if (handle) await overlay.release(first.ino, handle);
          const beforeRetry = otherRootLookups;
          resume();
          if (outcome === "forget failure") {
            await assert.rejects(acquired, error => error === failure);
            await assert.rejects(overlay.getattr(first.ino), { code: "EBADF" });
            assert.equal(references, 0);
            await overlay.destroy();
            return;
          }
          const retained = await acquired;
          if (outcome === "copy-up") assert.equal(otherRootLookups, beforeRetry + 1);
          if (outcome !== "copy-up") assert.equal(retained.ino, first.ino);
          assert.equal((await overlay.getattr(retained.ino)).type, keeper === "child" ? "directory" : "file");
          await overlay.forget(retained.ino, 1);
          await assert.rejects(overlay.getattr(retained.ino), { code: "EBADF" });
          assert.equal(references, 0);
          await overlay.destroy();
        } finally {
          resume();
          await Promise.allSettled([overlay.destroy(), scoped.destroy()]);
          await backing.destroy();
          await other.destroy();
        }
      });
    }
  }
}
