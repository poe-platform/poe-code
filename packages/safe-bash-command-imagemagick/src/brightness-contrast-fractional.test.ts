import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n");
// ImageMagick 7.1.2-35 Q16-HDRI, MSB raw RGB output.
const cases = [
    { name: "brightness and contrast", operations: ["-brightness-contrast", "10x30"], depth: "16", expected: "033a6072bdab0618c7b5ffffffffffff4aef" },
    { name: "fractional brightness", operations: ["-brightness-contrast", "0.3x0"], depth: "16", expected: "0fd45115925611d6995de8acc488d1954206" },
    { name: "identity after fractional arithmetic", operations: ["-evaluate", "add", "0.3%", "-brightness-contrast", "0"], depth: "16", expected: "0fd45115925611d6995de8acc488d1954206" },
    { name: "fractional arithmetic control", operations: ["-evaluate", "add", "0.3%"], depth: "16", expected: "0fd45115925611d6995de8acc488d1954206" },
    { name: "8-bit control", operations: ["-brightness-contrast", "10x30"], depth: "8", expected: "0360bd06c7ffffff4b" },
];

    it.each(cases)(`sync: preserves fractional brightness-contrast samples for $name`, async ({ operations, depth, expected }) => {
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["/a.ppm", input], ["/out", keep]]);

        const argv = ["/a.ppm", ...operations, "-endian", "MSB", "-depth", depth, "rgb:/out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
