import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { compositePixelsSteps } from "./composite-pixels.js";
import { runMagickCliSync } from "./index.js";

it.each([
    { name: "equal partial alpha", da: 128, sa: 128, hasAlpha: true, expected: [110, 70, 120, 127] },
    { name: "unequal partial alpha", da: 64, sa: 192, hasAlpha: true, expected: [38, 94, 200, 160] },
    { name: "transparent source", da: 128, sa: 0, hasAlpha: true, expected: [200, 40, 20, 128] },
    { name: "transparent destination", da: 0, sa: 128, hasAlpha: true, expected: [20, 100, 220, 128] },
    { name: "both transparent", da: 0, sa: 0, hasAlpha: true, expected: [0, 0, 0, 0] },
    { name: "both opaque RGBA", da: 255, sa: 255, hasAlpha: true, expected: [0, 0, 0, 0] },
    { name: "opaque RGBA destination", da: 255, sa: 128, hasAlpha: true, expected: [200, 40, 20, 127] },
    { name: "opaque RGB destination", da: 255, sa: 128, hasAlpha: false, expected: [100, 20, 10, 255] },
    { name: "both opaque RGB", da: 255, sa: 255, hasAlpha: false, expected: [0, 0, 0, 255] },
])("Xor preserves straight RGB for $name", ({ da, sa, hasAlpha, expected }) => {
    const dst = { width: 1, height: 1, hasAlpha, data: Uint8Array.of(200, 40, 20, da) };
    const src = { width: 1, height: 1, hasAlpha: true, data: Uint8Array.of(20, 100, 220, sa) };
    const out = new Uint8Array(4);
    for (const ignored of compositePixelsSteps(dst, src, out, "Xor", 0, 0)) { /* drain */ }
    expect([...out]).toEqual(expected);
});

it("Xor retains fractional working samples until output quantization", () => {
    const dst = { width: 1, height: 1, hasAlpha: true, data: Float64Array.of(200.5, 40.5, 20.5, 128) };
    const src = { ...dst, data: Float64Array.of(20, 100, 220, 128) };
    const out = new Float64Array(4);
    for (const ignored of compositePixelsSteps(dst, src, out, "Xor", 0, 0)) { /* drain */ }
    for (const [channel, expected] of [110.25, 70.25, 120.25, 32512 / 255].entries()) {
        expect(out[channel]).toBeCloseTo(expected, 10);
    }
});

it("magick composites partially transparent PNGs with Xor", async () => {
    const files = new Map<string, Uint8Array>();
    for (const [name, data] of [
        ["base.png", [200, 40, 20, 128]],
        ["overlay.png", [20, 100, 220, 128]],
    ] as const) {
        files.set(name, await sharp(Uint8Array.from(data), { raw: { width: 1, height: 1, channels: 4 } }).png().toBuffer());
    }
    const result = runMagickCliSync(["base.png", "overlay.png", "-compose", "Xor", "-composite", "out.png"], files);
    expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
    // Recorded @imagemagick/magick-wasm 0.0.47 lossless PNG reference.
    expect([...decodeImage(files.get("out.png")!).data]).toEqual([110, 70, 120, 127]);
});
