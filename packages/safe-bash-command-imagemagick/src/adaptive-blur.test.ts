import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const input = Buffer.concat([Buffer.from("P6\n5 4\n255\n"), Buffer.from(Array.from({ length: 60 }, (_, i) => (i * i * 7 + 17 * i + 23) % 256))]);
// Binary PPM digests from ImageMagick 7.1.2-35 Q16-HDRI, distinct from ordinary blur.
const cases = [
    { geometry: "1x1", digest: "a13a61a8c45399fbb3c43e8f7a34c331578a2c525c59a7516e72fd911e856ee7" },
    { geometry: "0x1", digest: "0dde257147e2fec6858250ff305d7983a5c182da7a4a7689db7e1a19754df129" },
];

it.each(cases)(`matches native adaptive blur $geometry (sync)`, async ({ geometry, digest }) => {
    const files = new Map([["/image.ppm", input]]);

    const args = ["/image.ppm", "-adaptive-blur", geometry, "-depth", "8", "ppm:/out.ppm"];

    const result = runMagickCliSync(args, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const output = files.get("/out.ppm")!;
    expect(createHash("sha256").update(output).digest("hex")).toBe(digest);
});

    it.each(["bad", "", "2x1junk", "5000x1"])(`rejects invalid adaptive blur without replacing output (sync, %j)`, async geometry => {
        const previous = new TextEncoder().encode("keep this output");
        const files = new Map<string, Uint8Array>([["/image.ppm", input], ["/out.ppm", previous]]);

        const args = ["/image.ppm", "-adaptive-blur", geometry, "ppm:/out.ppm"];
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).not.toBe(0);
        expect(files.get("/out.ppm")).toEqual(previous);
    });

    it(`expands adaptive blur properties and preserves pixels for zero sigma (sync)`, async () => {
        const files = new Map([["/image.ppm", input]]);

        const args = ["/image.ppm", "-set", "option:blur", "2x0", "-adaptive-blur", "%[blur]", "-depth", "8", "ppm:/out.ppm"];
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(Buffer.from(files.get("/out.ppm")!)).toEqual(input);
    });

it.each([
    ["1x1", "41a25a753f1553c6425462727ac9a09c030f467b91b1e4b160218cf6182078b99bae7a312e3c83c951ae7b4d68be5fab"],
    ["0x1", "42ee637146b162e7425462727ac9a09c1a2c52b58aa3be44617a8525213373ec74b579293f537d544c8f726f671d6feb"],
])(`matches native 16-bit adaptive blur with alpha (sync, %s)`, async (geometry, expected) => {
    const pixels = Buffer.alloc(48);
    for (let i = 0; i < 24; i++) pixels.writeUInt16BE((i * i * 997 + 311 * i + 23) % 65536, i * 2);
    const pam = Buffer.concat([Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), pixels]);
    const files = new Map([["/image.pam", pam]]);

    const args = ["/image.pam", "-adaptive-blur", geometry, "-depth", "16", "-endian", "MSB", "rgba:/out.rgba"];
    const result = runMagickCliSync(args, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(Buffer.from(files.get("/out.rgba")!).toString("hex")).toBe(expected);
});
