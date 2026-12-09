import { mkdirFusePath } from '../src/fs/fuse-path-mutations.js';
import { readFuseFile } from '../src/fs/fuse-runtime.js';
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
const bytes = (value: string) => new TextEncoder().encode(value);
it.each(["devices", "mount"] as const)("%s forget does not wait for a publication retaining another reference", async (wrapper) => {
    const memory = createMemoryFuseFileSystem(), backing = memory;
    await mkdirFusePath(memory, "/directory");
    const fs = wrapper === "devices" ? createDeviceFuseFileSystem(backing)
        : createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]);
    const parent = await fs.lookup(fs.root, bytes("directory"));
    const entry = await fs.publish!(parent.ino, bytes("output"), (async function* () {
        const traversal = await fs.lookup(fs.root, bytes("directory"));
        await fs.forget(traversal.ino, 1);
        yield bytes("data");
    })(), { expected: null });
    expect(await readFuseFile(memory, "/directory/output")).toEqual(bytes("data"));
    await fs.forget(entry.ino, 1);
    await fs.forget(parent.ino, 1);
    await fs.destroy();
    await backing.destroy();
}, 1000);
