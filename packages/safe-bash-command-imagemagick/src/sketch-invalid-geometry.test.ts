import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, seed 42, RGBA8 output.

    it.each([
        ["bad", 1, "4b454550"],
        ["0x1", 0, "4a95dfffffff77ff"],
        ["1x1+30", 0, "4a93ddffffff70ff"],
    ] as const)(`sync: validates sketch geometry %s before replacing output`, async (geometry, exitCode, expected) => {
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["/out.raw", keep]]);

        const args = ["-seed", "42", "xc:#204060", "xc:#b06020", "+append", "-sketch", geometry, "-depth", "8", "rgba:/out.raw"];

        const result = runMagickCliSync(args, files);
        expect.soft(result.exitCode).toBe(exitCode);
        const error = result.stderr;
        if (exitCode) expect.soft(error).toContain("invalid argument for option '-sketch'");
        else expect(error).toBe("");
        const output = files.get("/out.raw")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
