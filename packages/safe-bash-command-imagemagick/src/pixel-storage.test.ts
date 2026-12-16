import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PixelStorage } from "./pixel-storage.js";

it("reads derived planes without spilling them, including unaligned ranges", async () => {
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    const storage = new PixelStorage({ fs, cwd: "/", env: {}, signal });
    const write = vi.spyOn(fs, "write");
    const source = await storage.append(new Uint8Array([1, 2, 3, 4]));
    const plane = storage.derive(16, async (offset, length) => {
        const bytes = await storage.read(source, 4);
        return Uint8Array.from({ length }, (_, i) => bytes[(offset + i) % 4]!);
    });
    expect(await storage.read(plane + 3, 7)).toEqual(new Uint8Array([4, 1, 2, 3, 4, 1, 2]));
    expect(write).not.toHaveBeenCalled();
    await expect(storage.write(plane, new Uint8Array([9]))).rejects.toThrow();
    await storage.close();
    await expect(storage.read(plane, 1)).rejects.toThrow();
    await fs.destroy();
});

it("checks cancellation after a derived read", async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const storage = new PixelStorage({ fs, cwd: "/", env: {}, signal: controller.signal });
    const reason = new Error("cancel derived samples");
    const plane = storage.derive(8, async (_, length) => {
        controller.abort(reason);
        return new Uint8Array(length);
    });
    await expect(storage.read(plane, 8)).rejects.toBe(reason);
    await storage.close();
    await fs.destroy();
});

it("releases caller-owned scratch when a derived plane is cancelled during a source read", async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const storage = new PixelStorage({ fs, cwd: "/", env: {}, signal: controller.signal }, 1);
    const opened = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
    const reason = new Error("cancel retained plane");
    try {
        const source = await storage.append(new Uint8Array(32768).fill(19));
        const plane = storage.derive(32768, (offset, length) => storage.read(source + offset, length));
        const read = fs.read.bind(fs);
        vi.spyOn(fs, "read").mockImplementation(async (...args) => {
            const bytes = await read(...args);
            controller.abort(reason);
            return bytes;
        });
        await expect(storage.read(plane, 8192)).rejects.toBe(reason);
    } finally {
        await storage.close();
        expect(opened).toHaveBeenCalledTimes(1);
        expect(released).toHaveBeenCalledTimes(1);
        await fs.destroy();
    }
});

it("enforces caller scratch limits before allocating and checks time during IO", async () => {
    const { MagickResourceLimits } = await import("./resource-limits.js");
    const fs = createMemoryFuseFileSystem();
    const storage = new PixelStorage({ fs, cwd: "/", env: {}, signal: new AbortController().signal });
    const resources = new MagickResourceLimits();
    try {
        resources.set("memory", "0");
        resources.set("disk", "32");
        storage.resources = resources;
        const position = storage.allocate(16);
        expect(() => storage.allocate(17)).toThrow("disk resource limit");
        resources.set("time", "0");
        await expect(storage.write(position, new Uint8Array(16))).rejects.toThrow("time resource limit");
    } finally { await storage.close(); await fs.destroy(); }
});
