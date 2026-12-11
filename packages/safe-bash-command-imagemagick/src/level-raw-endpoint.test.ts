import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: the infinite working sample exports as white.

    it.each([
        { coder: "gray", depth: "8", clamp: false, expected: "ff" },
        { coder: "rgb", depth: "8", clamp: false, expected: "ffffff" },
        { coder: "rgb", depth: "16", clamp: false, expected: "ffffffffffff" },
        { coder: "gray", depth: "8", clamp: true, expected: "ff" },
    ])(`sync: exports the bright negative-gamma endpoint to $depth-bit $coder (clamp=$clamp)`, async ({ coder, depth, clamp, expected }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["xc:black", "+level", "25%,75%,-1", "-format", "%[fx:r]", "-write", "info:",
            ...(clamp ? ["-clamp"] : []), "-depth", depth, "-endian", "MSB", `${coder}:/out.raw`];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("inf");
        const output = files.get("/out.raw")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
