import { expect, it } from "vitest";
import type { ImageByteStorage } from "@poe-code/image-ast/portable";
import { identifyFeaturesSteps, identifyStoredFeatures } from "./identify-features.js";

it("keeps high-depth reads bounded across wide rows and distant neighbors", () => {
    const width = 2051, height = 3, steps = identifyFeaturesSteps({ width, height, space: "grey16", hasAlpha: false }, 2);
    let next = steps.next(), reads = 0;
    while (!next.done) {
        if (!next.value) { next = steps.next(); continue; }
        const { position, length } = next.value;
        expect(length).toBeLessThanOrEqual(4096);
        expect(position).toBeGreaterThanOrEqual(0);
        expect(position + length).toBeLessThanOrEqual(width * height * 4);
        const data16 = new Uint16Array(length);
        for (let i = 0; i < length; i += 4) data16[i] = ((position + i) / 4) % 65536;
        next = steps.next({ data: new Uint8Array(length), data16 });
        reads++;
    }
    expect(reads).toBeGreaterThan(40);
    expect(next.value).toContain("    Gray:\n      Angular Second Moment:\n");
});

it("omits features when the requested distance has no interior pairs", () => {
    expect(identifyFeaturesSteps({ width: 2, height: 2, space: "srgb", hasAlpha: false }, 2).next()).toEqual({ done: true, value: "" });
});

it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER])("rejects invalid dimensions before reading pixels: %s", width => {
    expect(() => identifyFeaturesSteps({ width, height: 2, space: "srgb", hasAlpha: false }, 1).next()).toThrow("dimensions exceed resource limits");
});

it("preserves cancellation during stored feature reads", async () => {
    const controller = new AbortController(), reason = new Error("cancel texture analysis");
    let reads = 0;
    const storage: ImageByteStorage = {
        allocate() { throw new Error("features must not allocate pixel storage"); },
        async write() { throw new Error("features must not write pixels"); },
        async read(_position, length) { reads++; controller.abort(reason); return new Uint8Array(length); }
    };
    await expect(identifyStoredFeatures({ width: 3, height: 3, position: 0,
        format: "png", density: 72, channels: 4, hasAlpha: true, space: "srgb", depth: "uchar" }, storage, 1, 6, controller.signal)).rejects.toBe(reason);
    expect(reads).toBe(1);
});
