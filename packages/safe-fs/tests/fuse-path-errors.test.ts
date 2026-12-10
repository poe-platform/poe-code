import { mkdirFusePath } from '../src/fs/fuse-path-mutations.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { resolveFusePath, resolveFusePublicationTarget } from "../src/fs/fuse-runtime.js";
test("FUSE path traversal preserves the requested operand in missing-entry diagnostics", async () => {
    const backing = createMemoryFuseFileSystem();
    await mkdirFusePath(backing, "/dir");
    const fs = backing;
    await assert.rejects(resolveFusePath(fs, "/dir/missing"), { code: "ENOENT", path: "/dir/missing", syscall: "lookup" });
    await fs.destroy();
});
test("FUSE path error annotation preserves existing backend paths and opaque failures", async () => {
    const fs = createMemoryFuseFileSystem();
    for (const reason of [new FsError("EACCES", { path: "/provider" }), new Error("host failure"), null, false]) {
        const failing = { ...fs, async lookup() { throw reason; } };
        await assert.rejects(resolveFusePath(failing, "/operand"), error => error === reason);
    }
    await fs.destroy();
});
test("FUSE path error annotation retains backend-specific diagnostics", async () => {
    const fs = createMemoryFuseFileSystem();
    const reason = new FsError("EFBIG", { syscall: "lookup", message: "decoded input byte limit exceeded" });
    const failing = { ...fs, async lookup() { throw reason; } };
    await assert.rejects(resolveFusePath(failing, "/operand"), {
        code: "EFBIG", path: "/operand", cause: reason,
        message: "EFBIG: decoded input byte limit exceeded, lookup '/operand'",
    });
    await fs.destroy();
});
test("FUSE path error annotation preserves cancellation reasons including falsey values", async () => {
    const fs = createMemoryFuseFileSystem();
    for (const reason of [new FsError("ENOENT"), null, false, 0, ""]) {
        const controller = new AbortController();
        const failing = { ...fs, async lookup() { controller.abort(reason); throw reason; } };
        await assert.rejects(resolveFusePath(failing, "/operand", { signal: controller.signal }), error => error === reason);
    }
    await fs.destroy();
});

for (const resolve of [resolveFusePath, resolveFusePublicationTarget])
    test(`${resolve.name} preserves foreign failures when lookup also cancels`, async () => {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/dir");
        const foreign = new Error("provider failure");
        try {
            for (const failure of [foreign, { code: "E_CANCELLED" }, new AggregateError([foreign], "foreign failures"), null, false, 0, ""]) {
                const controller = new AbortController();
                let forgotten = 0;
                const failing = { ...fs,
                    async lookup(...args: Parameters<typeof fs.lookup>) {
                        if (args[0] !== fs.root) {
                            controller.abort(new Error("caller cancelled"));
                            throw failure;
                        }
                        return fs.lookup(...args);
                    },
                    async forget(...args: Parameters<typeof fs.forget>) {
                        forgotten += args[1];
                        await fs.forget(...args);
                    },
                };
                await assert.rejects(resolve(failing, "/dir/operand", { signal: controller.signal }), error => error === failure);
                assert.equal(forgotten, 1);
            }
        } finally { await fs.destroy(); }
    });

for (const resolve of [resolveFusePath, resolveFusePublicationTarget]) {
    test(resolve.name + " preserves its failure precedence when traversal also cancels", async () => {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/dir");
        try {
            for (const operation of ["getattr", "lookup"] as const) {
                const controller = new AbortController();
                const cancellation = new Error("caller cancelled");
                const failure = new FsError("EACCES", { path: "/provider" });
                let forgotten = 0;
                const failing = { ...fs,
                    async getattr(...args: Parameters<typeof fs.getattr>) {
                        if (operation === "getattr") {
                            controller.abort(cancellation);
                            throw failure;
                        }
                        return fs.getattr(...args);
                    },
                    async lookup(...args: Parameters<typeof fs.lookup>) {
                        if (args[0] !== fs.root) {
                            controller.abort(cancellation);
                            throw failure;
                        }
                        return fs.lookup(...args);
                    },
                    async forget(...args: Parameters<typeof fs.forget>) {
                        forgotten += args[1];
                        await fs.forget(...args);
                        throw new Error("cleanup failure");
                    },
                };
                const expected = resolve === resolveFusePublicationTarget ? failure : cancellation;
                await assert.rejects(resolve(failing, "/dir/operand", { signal: controller.signal }), error => error === expected);
                assert.equal(forgotten, operation === "lookup" ? 1 : 0);
            }
        } finally { await fs.destroy(); }
    });

    test(resolve.name + " cancels after a successful lookup and retires its reference", async () => {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/dir");
        const controller = new AbortController();
        const cancellation = new Error("caller cancelled");
        let forgotten = 0;
        const cancelling = { ...fs,
            async lookup(...args: Parameters<typeof fs.lookup>) {
                const entry = await fs.lookup(...args);
                controller.abort(cancellation);
                return entry;
            },
            async forget(...args: Parameters<typeof fs.forget>) {
                forgotten += args[1];
                await fs.forget(...args);
            },
        };
        try {
            await assert.rejects(resolve(cancelling, "/dir", { signal: controller.signal }), error => error === cancellation);
            assert.equal(forgotten, 1);
        } finally { await fs.destroy(); }
    });
}
