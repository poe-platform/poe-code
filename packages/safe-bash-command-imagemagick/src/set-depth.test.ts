import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Expected outputs from ImageMagick 7.1.2-35 Q16-HDRI.

    it.each([
        ["xc:red", "3.9", ["-format", "%z|%[depth]", "info:/out"], "3|3"],
        ["xc:#73889a", "8bits", ["-format", "%z|%[depth];", "info:/out"], "8|8;"],
        ["xc:red", "0x10", ["-format", "%z|%[depth]", "info:/out"], "0|0"],
        ["xc:red", "abc", ["-format", "%z|%[depth]", "info:/out"], "0|0"],
        ["xc:#73889a", "8", ["-format", "%z|%[depth];", "info:/out"], "8|8;"],
        ["xc:#73889a", "4", ["-format", "%z|%[depth];", "info:/out"], "4|4;"],
        ["xc:#73889a", "4", ["-depth", "8", "rgb:/out"], Buffer.from("73889a", "hex")],
    ] as const)(`reads depth metadata as a leading decimal integer (sync): %s %s`, async (input, depth, output, expected) => {
        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const args = [input, "-set", "depth", depth, ...output];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes)).toEqual(Buffer.from(expected));
    });
