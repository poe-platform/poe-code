import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: border and splice expand every combined plane.

    it.each([
        { name: "border extra plane", operations: ["-bordercolor", "black", "-border", "1"], combine: true, channel: "10", expected: "5x4" },
        { name: "splice extra plane", operations: ["-splice", "1x1+1+1"], combine: true, channel: "10", expected: "4x3" },
        { name: "border visible image", operations: ["-bordercolor", "black", "-border", "1"], combine: true, expected: "5x4" },
        { name: "splice visible image", operations: ["-splice", "1x1+1+1"], combine: true, expected: "4x3" },
        { name: "border red plane", operations: ["-bordercolor", "black", "-border", "1"], combine: false, channel: "R", expected: "5x4" },
        { name: "splice red plane", operations: ["-splice", "1x1+1+1"], combine: false, channel: "R", expected: "4x3" },
        { name: "unchanged extra plane", operations: [], combine: true, channel: "10", expected: "3x2" },
        { name: "copy border extra plane", operations: ["-compose", "Copy", "-border", "1"], combine: true, channel: "10", expected: "5x4" },
    ])(`sync: $name`, async ({ operations, combine, channel, expected }) => {
        const input = Buffer.from([17, 34, 51, 68, 85, 102].flatMap(value => [value, value, value, 255]));
        const files = new Map([["in.raw", input], ["out", Buffer.from("KEEP")]]);

        const argv = ["-size", "3x2", "-depth", "8", "rgba:in.raw",
            ...(combine ? ["rgba:in.raw", "rgba:in.raw", "xc:white", "rgba:in.raw", "-combine"] : []),
            ...operations, ...(channel ? ["-channel", channel, "-separate", "+channel"] : []),
            "-format", "%wx%h", "info:out"];

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = files.get("out")!;
        expect(Buffer.from(output).toString()).toBe(expected);
    });
