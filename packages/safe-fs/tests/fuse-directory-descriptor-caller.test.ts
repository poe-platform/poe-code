import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { readFuseDirectory, resolveFusePath } from "../src/fs/fuse-runtime.js";
import { descriptorFileSystem } from "../../safe-bash/src/shell/descriptor-filesystem.js";
const sink = { async write() { } };
const input = () => ({ stdin: (async function* () { })(), stdout: sink, stderr: sink });
const names = (entries: readonly {
    name: Uint8Array;
}[]) => entries.map(e => new TextDecoder().decode(e.name));
it("enumerates the caller's live sparse fd map and filters closed descriptors", async () => {
    const memory = createMemoryFuseFileSystem(), io = input();
    const a = { output: sink, closed: false }, b = { output: sink, closed: true };
    const descriptors = new Map([[1, a], [7, b]]);
    const cleanupFailures: unknown[] = [];
    const core = descriptorFileSystem(memory, { ...io, descriptors }, 100, () => { throw new Error("limit"); }, cleanupFailures);
    try {
        expect(names(await readFuseDirectory(core, "/dev/fd"))).toEqual(["1"]);
        b.closed = false;
        expect(names(await readFuseDirectory(core, "/dev/fd"))).toEqual(["1", "7"]);
        const entry = await resolveFusePath(core, "/dev/fd"), dh = await core.opendir(entry.ino);
        const page = await core.readdir(entry.ino, dh, 0n, 1);
        descriptors.set(1, { output: sink, closed: false });
        await expect(core.readdir(entry.ino, dh, page.entries[0]!.nextOffset, 1)).rejects.toMatchObject({ code: "EAGAIN" });
        await core.releasedir(entry.ino, dh);
        await entry.forget();
        expect(a.closed).toBe(false);
        expect(b.closed).toBe(false);
    }
    finally {
        await core.destroy();
        await memory.destroy();
        expect(cleanupFailures).toEqual([]);
    }
});
it("enumerates default stdin stdout and stderr without materializing another fd table", async () => {
    const cleanupFailures: unknown[] = [];
    const memory = createMemoryFuseFileSystem(), core = descriptorFileSystem(memory, input(), 100, () => { throw new Error("limit"); }, cleanupFailures);
    try {
        expect(names(await readFuseDirectory(core, "/dev/fd"))).toEqual(["0", "1", "2"]);
    }
    finally {
        await core.destroy();
        await memory.destroy();
        expect(cleanupFailures).toEqual([]);
    }
});
