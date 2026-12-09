import { mkdirFusePath } from '../src/fs/fuse-path-mutations.js';
import { resolveFusePath, statFusePath } from '../src/fs/fuse-runtime.js';
import { scopeFuseFileSystem } from '../src/fs/fuse-scoped.js';
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
for (const kind of ["memory", "overlay"] as const)
        it(`${kind} snapshots retained confinement roots and ancestor bindings`, async () => {
            const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
            onTestFinished(async () => { await upper.destroy(); await lower.destroy(); });
            const fs = kind === "memory" ? upper : createOverlayFuseFileSystem({ upper, lower });
            onTestFinished(() => fs.destroy());
            await mkdirFusePath(fs, "/allowed");
            await mkdirFusePath(fs, "/outside");
            const allowed = await resolveFusePath(fs, "/allowed");
            const ancestors = allowed.ancestors.map(binding => ({ ...binding, name: binding.name.slice() }));
            const roots = [{ ino: allowed.ino, ancestors }];
            const view = scopeFuseFileSystem(fs, () => {}, new AbortController().signal, { writableRoots: roots });
            onTestFinished(async () => { await view.destroy(); await allowed.forget(); });
            roots[0] = { ino: fs.root, ancestors: [] };
            ancestors[0]!.name.fill(0);
            ancestors.length = 0;
            await expect(async () => mkdirFusePath(view, "/outside/escaped")).rejects.toMatchObject({ code: "EACCES" });
            await expect(statFusePath(fs, "/outside/escaped")).rejects.toMatchObject({ code: "ENOENT" });
            roots.length = 0;
            await mkdirFusePath(view, "/allowed/accepted");
            expect((await statFusePath(fs, "/allowed/accepted")).type).toBe("directory");
        });
