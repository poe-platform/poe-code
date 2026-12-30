import { symlinkFusePath } from '../src/fs/fuse-path-mutations.js';
import assert from "node:assert/strict";
import { it as test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { openFuseFile, readFuseFile, readFuseDirectory, resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { FsError } from "../src/contracts/errors.js";
test("open failure preserves its public error while draining failed handle and lookup cleanup", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", Uint8Array.of(1));
    const core = memory;
    const primary = new FsError("EACCES", { syscall: "getattr" });
    let released = 0, forgotten = 0;
    const fs = { ...core,
        async getattr(...args: Parameters<typeof core.getattr>) {
            if (args[1] !== undefined)
                throw primary;
            return core.getattr(...args);
        },
        async release(...args: Parameters<typeof core.release>) {
            await core.release(...args);
            released++;
            throw false;
        },
        async forget(...args: Parameters<typeof core.forget>) {
            await core.forget(...args);
            forgotten++;
            throw null;
        },
    };
    const cleanupFailures: unknown[] = [];
    try {
        await assert.rejects(openFuseFile(fs, "/file", { flag: "r", cleanupFailures }), error => error instanceof FsError
            && error.code === "EACCES" && error.syscall === "getattr" && error.path === "/file" && error.cause === primary);
        assert.equal(released, 1);
        assert.equal(forgotten, 1);
        assert.equal(cleanupFailures.length, 1);
        assert.ok(cleanupFailures[0] instanceof AggregateError);
        assert.deepEqual(cleanupFailures[0].errors, [false, null]);
    }
    finally {
        await core.destroy();
    }
});
for (const primary of [undefined, null, false, 0])
    test(`open cleanup preserves falsey acquisition failure ${String(primary)}`, async () => {
        const memory = createMemoryFuseFileSystem();
        await writeFuseFile(memory, "/file", Uint8Array.of(1));
        const core = memory;
        const secondary = new Error("retained handle cleanup failed");
        const cleanupFailures: unknown[] = [];
        let releases = 0;
        const fs = { ...core,
            async getattr(...args: Parameters<typeof core.getattr>) {
                if (args[1] !== undefined)
                    throw primary;
                return core.getattr(...args);
            },
            async release(...args: Parameters<typeof core.release>) {
                await core.release(...args);
                releases++;
                throw secondary;
            },
        };
        try {
            await assert.rejects(openFuseFile(fs, "/file", { flag: "r", cleanupFailures }), error => Object.is(error, primary));
            assert.equal(releases, 1);
            assert.deepEqual(cleanupFailures, [secondary]);
        }
        finally {
            await core.destroy();
        }
    });
for (const failure of ["second-inode-read", "metadata"] as const)
    test(`created file cleanup captures the acquisition receipt: ${failure}`, async () => {
        const memory = createMemoryFuseFileSystem();
        const core = memory;
        let released = 0;
        let forgotten = 0;
        let inodeReads = 0;
        const reason = new Error("receipt metadata failed");
        const fs = { ...core,
            create: async (...args: Parameters<NonNullable<typeof core.create>>) => {
                const entry = await core.create!(...args);
                return { ...entry,
                    get ino() {
                        if (++inodeReads > 1)
                            throw reason;
                        return entry.ino;
                    },
                    get attr() {
                        if (failure === "metadata")
                            throw reason;
                        return entry.attr;
                    },
                };
            },
            release: async (...args: Parameters<typeof core.release>) => { released++; await core.release(...args); },
            forget: async (...args: Parameters<typeof core.forget>) => { forgotten++; await core.forget(...args); },
        };
        try {
            if (failure === "metadata")
                await assert.rejects(openFuseFile(fs, "/new", { flag: "wx" }), error => error === reason);
            else
                await (await openFuseFile(fs, "/new", { flag: "wx" })).release();
            assert.equal(inodeReads, 1);
            assert.equal(released, 1);
            assert.equal(forgotten, 1);
        }
        finally {
            await core.destroy();
        }
    });
for (const method of ["getattr", "lookup", "readlink", "access", "open", "fileInfo", "read", "readAll", "create", "setattr", "append", "write", "flush", "opendir", "readdir"] as const) {
    for (const reason of [false, 0, "", null])
        test(`${method} getter cancellation refuses method admission: ${JSON.stringify(reason)}`, async () => {
            const memory = createMemoryFuseFileSystem();
            if (method !== "readAll") delete memory.readAll;
            await writeFuseFile(memory, "/input", Uint8Array.of(65));
            await symlinkFusePath(memory, "input", "/link");
            const controller = new AbortController();
            let invoked = 0;
            const fs = new Proxy(memory, { get(target, key) {
                    if (key === method) {
                        controller.abort(reason);
                        return async () => { invoked++; assert.fail("cancelled getter method was invoked"); };
                    }
                    const value = Reflect.get(target, key);
                    return typeof value === "function" ? value.bind(target) : value;
                } });
            const signal = controller.signal;
            const operation = method === "access" ? resolveFusePath(fs, "/.", { signal })
                : method === "open" ? openFuseFile(fs, "/link", { flag: "r", signal })
                : method === "opendir" || method === "readdir" ? readFuseDirectory(fs, "/", { signal })
                    : method === "create" ? writeFuseFile(fs, "/new", Uint8Array.of(66), { signal, flag: "wx" })
                        : method === "setattr" || method === "write" || method === "flush" ? writeFuseFile(fs, "/input", Uint8Array.of(66), { signal })
                            : method === "append" ? writeFuseFile(fs, "/input", Uint8Array.of(66), { signal, flag: "a" })
                                : readFuseFile(fs, "/link", { signal, maxBytes: 16 });
            await assert.rejects(operation, error => Object.is(error, reason));
            assert.equal(invoked, 0);
        });
}
