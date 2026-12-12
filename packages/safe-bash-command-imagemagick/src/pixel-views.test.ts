import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import type { StoredRgbaImage } from "@poe-code/image-ast/portable";
import { PixelStorage } from "./pixel-storage.js";
import { composite16PixelSteps } from "./composite16.js";
import { compositeStoredView, prepareStored16BitOutput, prepareStoredInactiveAlphaOutput } from "./pixel-views.js";

it.each([false, true].flatMap(highDepth => [false, true].flatMap(alpha => [-3, 7].map(left => ({ highDepth, alpha, left })))))
("retains exact eager samples with bounded, unaligned view reads: %j", async ({ highDepth, alpha, left }) => {
    const fs = createMemoryFuseFileSystem(), storage = new PixelStorage({ fs, cwd: "/", env: {}, signal: new AbortController().signal });
    try {
        const makeImage = async (width: number, height: number, seed: number): Promise<StoredRgbaImage> => {
            const samples = Float64Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 123.25 : (i * seed % 321) - 23.125);
            const data16 = Uint16Array.from(samples, value => Math.round(Math.max(0, Math.min(65535, value * 257))));
            return { width, height, hasAlpha: alpha, channels: alpha ? 4 : 3, space: "srgb", format: "png", depth: "uchar", density: 72,
                position: await storage.append(Uint8Array.from(samples, value => Math.round(Math.max(0, Math.min(255, value))))),
                storedEvaluateSamples: await storage.append(new Uint8Array(samples.buffer)),
                ...(highDepth ? { storedData16: { position: await storage.append(new Uint8Array(data16.buffer)), length: data16.length } } : {}) };
        };
        const base = await makeImage(37, 5, 7), overlay = await makeImage(29, 3, 13);
        const expected = new Uint8Array(base.width * base.height * 4 * (highDepth ? 2 : 1)), working = new Uint8Array(base.width * base.height * 32);
        const steps = composite16PixelSteps(base, overlay, left, 1, "over", undefined, false, 0, true);
        let next = steps.next();
        while (!next.done) {
            const request = next.value;
            let reply: Uint8Array | undefined;
            if (request?.kind === "read") {
                const image = request.image === 1 ? overlay : base;
                reply = await storage.read(image.storedEvaluateSamples! + request.position * 8, request.length * 8);
            }
            if (request?.kind === "write") (request.evaluate ? working : expected).set(request.data, request.position * (request.evaluate ? 8 : highDepth ? 2 : 1));
            next = steps.next(reply);
        }
        const view = compositeStoredView(base, overlay, storage, left, 1, true);
        const readUnaligned = async (position: number, length: number) => {
            const bytes = new Uint8Array(length);
            for (let offset = 0; offset < length; offset += 137) bytes.set(await storage.read(position + offset, Math.min(137, length - offset)), offset);
            return bytes;
        };
        expect(await readUnaligned(view.storedEvaluateSamples!, working.length)).toEqual(working);
        expect(await readUnaligned(view.storedData16?.position ?? view.position, expected.length)).toEqual(expected);
        const prepared = prepareStoredInactiveAlphaOutput(await prepareStored16BitOutput({ ...view, hasAlpha: false }, storage, new AbortController().signal), storage);
        const values = new Float64Array(working.buffer).slice();
        for (let i = 3; i < values.length; i += 4) values[i] = 255;
        expect(await readUnaligned(prepared.storedEvaluateSamples!, working.length)).toEqual(new Uint8Array(values.buffer));
        expect(await readUnaligned(prepared.storedData16!.position, values.length * 2)).toEqual(new Uint8Array(Uint16Array.from(values, value => Math.round(Math.max(0, Math.min(65535, Math.fround(value * 257))))).buffer));
        // Export preparation never replaces the source Float64 values.
        expect(await readUnaligned(view.storedEvaluateSamples!, working.length)).toEqual(working);
    } finally { await storage.close(); await fs.destroy(); }
});
