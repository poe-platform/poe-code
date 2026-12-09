import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { readFuseFile, readFuseFileStream } from "../src/fs/fuse-runtime.js";
const devices = () => createDeviceFuseFileSystem(createMemoryFuseFileSystem());
test("uncapped nonempty character reads require an explicit bound after one byte", async () => {
    for (const maxBytes of [undefined, Infinity]) {
        const core = devices();
        const requested: number[] = [];
        let released = 0;
        const watched: FuseFileSystem = { ...core,
            async read(...args) {
                requested.push(args[3]);
                if (requested.length > 4)
                    throw new Error("unbounded character read");
                return core.read(...args);
            },
            async release(...args) { released++; await core.release(...args); },
        };
        await assert.rejects(readFuseFile(watched, "/dev/zero", maxBytes === undefined ? {} : { maxBytes }), { code: "EFBIG", path: "/dev/zero" });
        assert.deepEqual(requested, [1]);
        assert.equal(released, 1);
    }
});
test("null whole-file reads remain empty without an arbitrary finite cap", async () => {
    const core = devices();
    assert.deepEqual(await readFuseFile(core, "/dev/null"), new Uint8Array());
    assert.deepEqual(await readFuseFile(core, "/dev/null", { maxBytes: 0 }), new Uint8Array());
});
test("finite whole-file character caps detect overflow without truncating", async () => {
    const core = devices();
    for (const maximum of [0, 5]) {
        const requested: number[] = [];
        const watched: FuseFileSystem = { ...core, async read(...args) { requested.push(args[3]); return core.read(...args); } };
        await assert.rejects(readFuseFile(watched, "/dev/zero", { maxBytes: maximum }), { code: "EFBIG", path: "/dev/zero" });
        assert.deepEqual(requested, [maximum + 1]);
    }
});
test("character streams remain bounded by consumer demand", async () => {
    const core = devices();
    let released = 0;
    const watched: FuseFileSystem = { ...core, async release(...args) { released++; await core.release(...args); } };
    const stream = readFuseFileStream(watched, "/dev/zero", { chunkSize: 3 });
    assert.deepEqual((await stream.next()).value, new Uint8Array(3));
    await stream.return(undefined);
    assert.equal(released, 1);
});
test("finite character input can be collected with an explicit sufficient cap", async () => {
    const core = devices();
    const input = Uint8Array.of(65, 66, 67);
    const finite: FuseFileSystem = { ...core, async read(_ino, _fh, offset, size) { return input.slice(Number(offset), Number(offset) + size); } };
    assert.deepEqual(await readFuseFile(finite, "/dev/zero", { maxBytes: 3 }), input);
});
test("regular file and stream limits retain their requested pathname", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", Uint8Array.of(1, 2));
    const core = memory;
    try {
        await assert.rejects(readFuseFile(core, "/input", { maxBytes: 1 }), { code: "EFBIG", path: "/input" });
        const stream = readFuseFileStream(core, "/input", { maxBytes: 1 });
        await assert.rejects(stream.next(), { code: "EFBIG", path: "/input" });
    }
    finally {
        await core.destroy();
    }
});
