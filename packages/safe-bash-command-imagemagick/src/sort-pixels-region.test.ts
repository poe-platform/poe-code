import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const cases = [
    {
        name: "sorts a translucent rectangular region",
        operations: ["-region", "2x1+1+0", "-sort-pixels"],
        expected: "983058809c246c802070b0ff20a040ff09126c80603020ff72244280630f2180"
    },
    {
        name: "carries the rectangular selection to subsequent edits",
        operations: ["-alpha", "opaque", "-region", "2x1+1+0", "-sort-pixels", "-negate", "+region"],
        expected: "2fcf6f00d03090ffdf8f4f0020a040ff1020c0ff603020ffd03090ffa01010ff"
    },
    {
        name: "sorts an opaque rectangular region",
        operations: ["-alpha", "opaque", "-region", "2x1+1+0", "-sort-pixels"],
        expected: "d03090ffd03090ff2070b0ff20a040ff1020c0ff603020ffd03090ffa01010ff"
    },
    {
        name: "sorts without a region",
        operations: ["-sort-pixels"],
        expected: "603020ffd03090802070b0ff20a040ff1020c080a0101080603020ffd0309080"
    }
];

    // ImageMagick 7.1.2-35 Q16-HDRI reference outputs, including stable intensity ties.
    it.each(cases)(`sync: $name`, async ({ operations, expected }) => {
        const files = new Map([
            ["in.raw", Buffer.from("d03090802070b0ff603020ff20a040ff1020c080603020ffd0309080a0101080", "hex")],
            ["out", new TextEncoder().encode("KEEP")]
        ]);

        const args = ["-size", "4x2", "-depth", "8", "rgba:in.raw", ...operations, "-depth", "8", "rgba:out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
