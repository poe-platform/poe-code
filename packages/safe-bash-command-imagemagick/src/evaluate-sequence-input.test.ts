// Legacy convert defers leading operators; convert-option-order.test.ts covers that contract.

import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    it.each([
        { label: "before the first image", prefix: [], suffix: ["i.png"], valid: false },
        { label: "after deleting all images", prefix: ["i.png", "+delete"], suffix: ["i.png"], valid: false },
        { label: "inside an empty image group", prefix: ["i.png", "("], suffix: ["i.png", ")"], valid: false },
        { label: "after the input image", prefix: ["i.png"], suffix: [], valid: true }
    ])(`sync: evaluate-sequence $label`, async ({ prefix, suffix, valid }) => {
        const samples = [10001, 23002, 30003, 40100, 65535, 1234, 45678, 54321];
        const input = encodeImage({ width: 2, height: 1, format: "png", space: "srgb", channels: 4,
            density: 72, hasAlpha: true, depth: "ushort",
            data: Uint8Array.from(samples, value => Math.round(value / 257)), data16: Uint16Array.from(samples)
        }, { format: "png" }).data;
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["i.png", input], ["o.png", original]]);

        const args = [...prefix, "-evaluate-sequence", "Mean", ...suffix, "PNG64:o.png"];

        const result = runMagickCliSync(args, files);
        const output = files.get("o.png")!;
        expect.soft(result.exitCode).toBe(valid ? 0 : 1);
        expect.soft(result.stdout).toBe("");
        if (valid) {
            expect(result.stderr).toBe("");
            const image = decodeImage(output);
            expect([image.width, image.height]).toEqual([2, 1]);
            expect(Array.from(image.data16 ?? [])).toEqual(samples);
        } else {
            expect.soft(result.stderr).toContain("no images found for operation '-evaluate-sequence'");
            expect.soft(output).toEqual(original);
        }
    });
