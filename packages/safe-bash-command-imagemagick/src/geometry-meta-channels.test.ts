import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, six distinct pixels in a 3x2 image.
const input = Buffer.from([17, 34, 51, 68, 85, 102].flatMap(value => [value, value, value, 255]));
const operations = [
    { name: "flip", args: ["-flip"], expected: "445566112233" },
    { name: "flop", args: ["-flop"], expected: "332211665544" },
    { name: "wrapped roll", args: ["-roll", "+1+1"], expected: "664455331122" },
    { name: "zero roll", args: ["-roll", "+0+0"], expected: "112233445566" },
];

    for (const channel of ["10", "R"]) {
        it.each(operations)(`sync: $name moves channel ${channel}`, async ({ args: operation, expected }) => {
            const files = new Map([["in.raw", input], ["out", Buffer.from("KEEP")]]);

            const args = ["-size", "3x2", "-depth", "8", "rgba:in.raw",
                ...(channel === "10" ? ["rgba:in.raw", "rgba:in.raw", "xc:white", "rgba:in.raw", "-combine"] : []),
                ...operation, "-channel", channel, "-separate", "+channel", "-depth", "8", "gray:out"];

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            expect(result.stdout).toBe("");
            const output = files.get("out")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        });
    }
