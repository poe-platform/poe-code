import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes, raw RGB at depth 8.
for (const width of [2, 1032])

    it.each([
        { name: "over-range enhancement", options: ["-enhance"], expected: "465a784d617f" },
        { name: "explicit clamp", options: ["-clamp", "-enhance"], expected: "404040404040" },
        { name: "scale control", options: [], expected: "465a784d617f" },
    ])(`preserves enhancement samples for $name via sync at width ${width}`, async ({ options, expected }) => {
        const input = new Uint8Array([...new TextEncoder().encode(`P6\n${width} 1\n255\n`), ...Array.from({ length: width * 3 }, (_, i) => [70, 90, 120, 77, 97, 127][i % 6]!)]);
        const files = new Map([["/in.ppm", input]]);

        const args = ["/in.ppm", "-evaluate", "multiply", "4", ...options,
            "-evaluate", "multiply", "0.25", "-depth", "8", "rgb:/out.raw"];

        const result = runConvertCliSync(args, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr })
            .toEqual({ exitCode: 0, stderr: "" });
        const output = files.get("/out.raw")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected.repeat(width / 2));
    });
