import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Complete raw output from native ImageMagick 7.1.2-35 Q16-HDRI.

    it.each([
        { offset: "50:0", expected: "05050f0f" },
        { offset: "0:50", expected: "01030b0d" },
        { offset: "0:0", expected: "01030b0d" },
        { offset: "50:0+1+1", expected: "05050f0f" },
        { offset: "0:50+1+1", expected: "01030b0d" },
        { offset: "50:25", expected: "01030b0d" },
        { offset: "50x0", expected: "02040709" },
        { offset: "0x50", expected: "01030b0d" },
        { offset: "50:25", gradient: true, expected: "ff0000ff00005500aa5500aa" },
        { offset: "0:50", gradient: true, expected: "ff0000ff00005500aa5500aa" },
    ])(`sync samples zero-axis ratios $offset (gradient=$gradient)`, async ({ offset, gradient, expected }) => {
        const input = new Uint8Array([...new TextEncoder().encode("P5\n5 4\n255\n"), ...Array.from({ length: 20 }, (_, i) => i + 1)]);
        const files = new Map([["in.pgm", input]]);

        const args = [...(gradient ? ["-size", "5x4", "gradient:red-blue"] : ["in.pgm", "-repage", "11x8-2+1"]),
            "-define", `sample:offset=${offset}`, "-sample", "2x2!", "-depth", "8", `${gradient ? "rgb" : "gray"}:out`];

        const result = runConvertCliSync(args, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
