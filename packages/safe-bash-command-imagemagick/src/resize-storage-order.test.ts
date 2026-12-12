import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { defaultStorageCacheBytes, PagedStorage, PagedStorageCache } from "@poe-code/safe-fs/storage";
import { resizePixelSteps } from "./resize-kernel.js";

it.each([false, true])("writes resize planes sequentially and releases caller scratch, cancel=%s", async cancel => {
    const fs = createMemoryFuseFileSystem(), cache = new PagedStorageCache(undefined, 65536);
    const controller = new AbortController(), reason = new Error("cancel resize output");
    const context = { fs, cwd: "/", env: {}, signal: controller.signal };
    const stores = [new PagedStorage(context, undefined, cache), new PagedStorage(context, undefined, cache)];
    const width = 1024, height = 300, bases = stores.map((store, lane) => store.allocate(width * height * (lane ? 32 : 4)));
    const original = fs.write!.bind(fs);
    const read = vi.spyOn(fs, "read"), write = vi.spyOn(fs, "write"), opened = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
    if (cancel) {
        write.mockImplementation(async (...args) => {
            const count = await original(...args);
            controller.abort(reason);
            return count;
        });
    }
    const steps = resizePixelSteps({ width: 1254, height: 367, hasAlpha: false }, width, height, true);
    const written = [0, 0];
    let next = steps.next(), peak = 0;
    const run = async () => {
        while (!next.done) {
            const request = next.value;
            let reply: Uint8Array | undefined;
            if (request?.kind === "read") reply = new Uint8Array(request.length).fill(127);
            if (request?.kind === "write") {
                const lane = request.evaluate ? 1 : 0;
                expect(request.position * (lane ? 8 : 1)).toBe(written[lane]);
                await stores[lane]!.write(bases[lane]! + request.position * (lane ? 8 : 1), request.data);
                written[lane]! += request.data.length;
                peak = Math.max(peak, cache.residentBytes);
            }
            next = steps.next(reply);
        }
        expect(peak).toBe(defaultStorageCacheBytes);
        expect(write.mock.calls.length).toBeGreaterThan(0);
        expect(read.mock.calls.length).toBe(0);
        expect(written).toEqual([width * height * 4, width * height * 32]);
    };
    try {
        if (cancel) await expect(run()).rejects.toBe(reason);
        else await run();
    } finally {
        for (const store of stores) await store.close();
        expect(cache.residentBytes).toBe(0);
        expect(released.mock.calls.length).toBe(opened.mock.calls.length);
        expect(await readFuseDirectory(fs, "/")).toEqual([]);
        await fs.destroy();
    }
});

it.each([false, true])("preserves exact byte and HDRI samples across strip boundaries, highDepth=%s", highDepth => {
    const width = 513, height = 9;
    const bytes = new Uint8Array(width * height * 4 * (highDepth ? 2 : 1));
    const working = new Uint8Array(width * height * 32);
    const steps = resizePixelSteps({ width: 519, height: 11, hasAlpha: true }, width, height, false, false, "lanczos3", highDepth, undefined, true);
    let next = steps.next();
    while (!next.done) {
        const request = next.value;
        let reply: Uint8Array | undefined;
        if (request?.kind === "read") {
            expect(request.evaluate).toBe(true);
            const samples = Float64Array.from({ length: request.length }, (_, i) => (request.position + i) % 4 === 3 ? 192.25 : ((request.position + i) * 17 % 513) - 128.125);
            reply = new Uint8Array(samples.buffer);
        }
        if (request?.kind === "write") (request.evaluate ? working : bytes).set(request.data, request.position * (request.evaluate ? 8 : highDepth ? 2 : 1));
        next = steps.next(reply);
    }
    const values = new Float64Array(working.buffer);
    expect(values.some(value => value < 0)).toBe(true);
    expect(values.some(value => !Number.isInteger(value))).toBe(true);
    expect([bytes, working].map(data => createHash("sha256").update(data).digest("hex"))).toMatchSnapshot();
});
