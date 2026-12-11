import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native 7.1.2-35 Q16-HDRI reads uninitialized palette mask/alpha samples.
// With GLIBC_TUNABLES=glibc.malloc.tcache_count=0, MALLOC_PERTURB_=1/85/170
// makes the white-mask red case output 00000000/ff000080/ffffffff.
// Preserve the source RGBA instead of reproducing allocator-dependent pixels.
const cases = [
    { name: "red with white mask", color: "ff000080", operations: ["-write-mask", "xc:white", "-unique-colors", "+write-mask"], hex: "ff000080" },
    { name: "green with white mask", color: "00ff0040", operations: ["-write-mask", "xc:white", "-unique-colors", "+write-mask"], hex: "00ff0040" },
    { name: "white mask alpha lookup", color: "ff000080", operations: ["-write-mask", "xc:white", "-unique-colors", "+write-mask"], text: "1x1:0.501961" },
    { name: "mask removed before extraction", color: "ff000080", operations: ["-write-mask", "xc:white", "+write-mask", "-unique-colors"], hex: "ff000080" },
    { name: "black mask", color: "ff000080", operations: ["-write-mask", "xc:black", "-unique-colors", "+write-mask"], hex: "ff000080" },
    { name: "sort pixels control", color: "ff000080", operations: ["-write-mask", "xc:white", "-sort-pixels", "+write-mask"], hex: "c0000080" }
];

    it.each(cases)(`sync: $name`, async ({ color, operations, hex, text }) => {
        const files = new Map<string, Uint8Array>();

        const args = [`xc:#${color}`, ...operations, ...(text
            ? ["-format", "%wx%h:%[fx:a]", "info:out"] : ["-depth", "8", "rgba:out"])];

        const result = runMagickCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        const output = files.get("out")!;
        expect(Buffer.from(output).toString(text ? "utf8" : "hex")).toBe(text ?? hex);
    });
