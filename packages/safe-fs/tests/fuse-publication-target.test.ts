import { mkdirFusePath, symlinkFusePath, removeFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/index.js";
import { resolveFusePublicationTarget } from "../src/fs/fuse-runtime.js";
for (const exists of [false, true])
    test(`publication retains a final symlink target: existing=${exists}`, async () => {
        const memory = createMemoryFuseFileSystem();
        await mkdirFusePath(memory, "/dir");
        if (exists)
            await writeFuseFile(memory, "/dir/output", new Uint8Array([1]));
        await symlinkFusePath(memory, "dir/output", "/alias");
        const raw = memory;
        let acquired = 0, forgotten = 0;
        const fs = { ...raw,
            async lookup(...args: Parameters<typeof raw.lookup>) { const entry = await raw.lookup(...args); acquired++; return entry; },
            async forget(...args: Parameters<typeof raw.forget>) { forgotten += args[1]; return raw.forget(...args); }
        };
        const target = await resolveFusePublicationTarget(fs, "/alias");
        assert.equal(new TextDecoder().decode(target.name), "output");
        assert.equal(target.entry?.attr.type, exists ? "file" : undefined);
        assert.equal(target.ancestors.length, exists ? 3 : 2);
        await removeFusePath(memory, "/alias");
        await symlinkFusePath(memory, "elsewhere", "/alias");
        await assert.rejects(raw.publish!(target.parent, target.name, (async function* () { yield new Uint8Array([2]); })(), {
            expected: target.entry?.attr.revision ?? null, ancestors: target.ancestors,
        }), { code: "EAGAIN" });
        await target.forget();
        assert.equal(acquired, forgotten);
    });
