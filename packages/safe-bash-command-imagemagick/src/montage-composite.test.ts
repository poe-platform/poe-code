import { expect, it } from "vitest";

import { runMontageCliSync } from "./index.js";

// Pixel output verified against ImageMagick 7.1.2-35 Q16-HDRI.

for (const test of [
    { name: "opaque", color: "blue", mask: [], composite: true, height: 1, pixels: "0000ffff0000" },
    { name: "translucent", color: "#0000ff80", mask: [], composite: true, height: 1, pixels: "7f0080ff0000" },
    { name: "black mask", color: "blue", mask: ["-size", "1x1", "xc:black"], composite: true, height: 1, pixels: "ff0000ff0000" },
    { name: "white mask", color: "blue", mask: ["-size", "1x1", "xc:white"], composite: true, height: 1, pixels: "0000ffff0000" },
    { name: "separate tiles", color: "blue", mask: [], composite: false, height: 2, pixels: "ff0000ff00000000ffffffff" }
]) {
    it(`sync: montage ${test.name} before tile placement`, async () => {

        const files = new Map<string, Uint8Array>();
        const args = ["-background", "white", "(", "-size", "2x1", "xc:red", "-repage", "3x1+0+0", ")",
            "(", "-size", "1x1", `xc:${test.color}`, "-repage", "3x1+1+0", ")", ...test.mask,
            ...(test.composite ? ["-composite"] : []), "-tile", "1x", "-geometry", "+0+0", "-depth", "8", "ppm:-"];
        let stderr = "", bytes: Uint8Array | undefined, exitCode: number;
        {
            const result = runMontageCliSync(args, files);
            ({ exitCode, stdoutBytes: bytes, stderr } = result);
        }
        expect(exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        expect(Buffer.from(bytes!)).toEqual(Buffer.concat([Buffer.from(`P6\n2 ${test.height}\n255\n`), Buffer.from(test.pixels, "hex")]));
    });
}
