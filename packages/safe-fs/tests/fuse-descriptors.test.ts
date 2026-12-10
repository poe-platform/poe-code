import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";

const bytes = (value: string) => new TextEncoder().encode(value);

it("keeps a descriptor inode while a concurrent metadata acquisition fails", async () => {
    const { createDeviceFuseFileSystem } = await import("../src/fs/devices/fuse.js");
    let rejectFirst!: (reason: unknown) => void;
    let resolveSecond!: (value: {
        type: "character";
        size: bigint;
    }) => void;
    let calls = 0;
    const source = { identity: {},
        async getattr() {
            calls++;
            if (calls === 1)
                return new Promise<{
                    type: "character";
                    size: bigint;
                }>((_, reject) => { rejectFirst = reject; });
            if (calls === 2)
                return new Promise<{
                    type: "character";
                    size: bigint;
                }>(resolve => { resolveSecond = resolve; });
            return { type: "character" as const, size: 0n };
        },
        async access() { }, async open() { return { getattr: this.getattr, async read() { return new Uint8Array(); }, async release() { } }; },
    };
    const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem(), { get: () => source, keys: () => [0, 1, 2] });
    const dev = await fs.lookup(fs.root, bytes("dev"));
    const first = fs.lookup(dev.ino, bytes("stdin"));
    const second = fs.lookup(dev.ino, bytes("stdin"));
    rejectFirst(false);
    await expect(first).rejects.toBe(false);
    resolveSecond({ type: "character", size: 0n });
    const entry = await second;
    expect(await fs.getattr(entry.ino)).toMatchObject({ type: "character" });
    await fs.forget(entry.ino, 1);
    await fs.forget(dev.ino, 1);
});
