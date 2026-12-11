import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = new TextEncoder().encode("P3\n3 2\n255\n10 25 40 50 65 80 90 105 120\n130 145 160 170 185 200 210 225 240\n");

// Native ImageMagick 7.1.2-35 Q16-HDRI, raw RGB8 bytes.
const cases = [
    { name: "column insertion alone", geometry: "1x0+0+0", after: [], hex: "0000000a19283241505a69780000008291a0aab9c8d2e1f0" },
    { name: "column insertion then negate", geometry: "1x0+0+0", after: ["-negate"], hex: "ffffff0a1928cdbeaf5a6978ffffff8291a0aab9c8d2e1f0" },
    { name: "cleared region", geometry: "1x0+0+0", after: ["+region", "-negate"], hex: "fffffff5e6d7cdbeafa59687ffffff7d6e5f5546372d1e0f" },
    { name: "row insertion then negate", geometry: "0x1+0+0", after: ["-negate"], hex: "0000000000000000000a1928cdbeaf5a69788291a0aab9c8d2e1f0" },
    { name: "selection after another splice", geometry: "1x0+0+0", after: ["-splice", "1x0+0+0", "-negate"], hex: "ffffffffffff0a1928cdbeaf5a6978ffffffffffff8291a0aab9c8d2e1f0" },
    { name: "replacement region", geometry: "1x0+0+0", after: ["-region", "1x1+1+0", "-negate"], hex: "000000f5e6d73241505a69780000008291a0aab9c8d2e1f0" },
    { name: "identity splice", geometry: "0x0+0+0", after: ["-negate"], hex: "0a1928cdbeaf5a69788291a0aab9c8d2e1f0" },
];

    it.each(cases)(`preserves native splice selection: $name (sync)`, async ({ geometry, after, hex }) => {
        const files = new Map([["/in.ppm", input]]);

        const args = ["/in.ppm", "-region", "1x1+1+0", "-splice", geometry, ...after, "-depth", "8", "rgb:/out"];

        const result = runConvertCliSync(args, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(hex);
    });
