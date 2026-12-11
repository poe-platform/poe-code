import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { resolveFusePath } from "../src/fs/fuse-runtime.js";

test("large inode paths do not repeatedly remove dense array prefixes", async () => {
    const fs = createMemoryFuseFileSystem();
    const depth = 20_000;
    const original = Array.prototype.shift;
    let queuedBehindRemovals = 0;
    Array.prototype.shift = function (this: unknown[]) {
        const first = this[0];
        if (first instanceof Uint8Array && first.length === 1 && first[0] === 46) {
            queuedBehindRemovals += this.length - 1;
        }
        return original.call(this);
    };
    try {
        const resolved = await resolveFusePath(fs, "/.".repeat(depth));
        await resolved.forget();
        assert.equal(resolved.ino, fs.root);
        // Count queued entries, not engine-specific memory moves or wall time.
        assert.ok(queuedBehindRemovals <= 8 * depth,
            `front removals had ${queuedBehindRemovals} queued entries behind them`);
    } finally {
        Array.prototype.shift = original;
        await fs.destroy();
    }
});
