import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 rejects bare radii with offsets but accepts dimensioned geometry.

    it.each(["1+2", "1-2", "1+0+0", "1", "1x1+2"])(`sync: validates spread radius %s`, async radius => {

        const args = ["xc:red", "xc:green", "xc:blue", "+append", "-seed", "2", "-virtual-pixel", "tile", "-interpolate", "bilinear", "-spread", radius, "-depth", "8", "rgb:-"];
        const stdout: Uint8Array[] = [];

        const result = runMagickCliSync(args, new Map());
        const valid = radius === "1" || radius === "1x1+2";
        expect(result.exitCode).toBe(valid ? 0 : 1);
        const error = result.stderr;
        if (valid) expect(error).toBe("");
        else expect(error).toContain("invalid argument for option '-spread'");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
        expect(Buffer.from(bytes).toString("hex")).toBe(valid ? "00633a7a4300004f62" : "");
    });
