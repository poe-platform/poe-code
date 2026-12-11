import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: Hald sampling uses the cube's interpolation,
// unlike ordinary CLUT, whose lookup extent also depends on the source.

for (const [method, sampled] of [["Nearest", "ffaaaa"], ["Integer", "aacfbf"], ["Spline", "d69fca"]] as const)
for (const placement of ["table", "source", "outer", "before-table", "reset", "override"] as const)
it(`sync: Hald ${method} interpolation in ${placement}`, async () => {
    const files = new Map<string, Uint8Array>();

    const args = ["-respect-parentheses", "(", "xc:#dfcfbf",
        ...(placement === "source" ? ["-interpolate", method] : []), ")", "(",
        ...(placement === "before-table" ? ["-interpolate", method] : []), "hald:2",
        ...(["table", "reset", "override"].includes(placement) ? ["-interpolate", method] : []), ")",
        ...(placement === "outer" ? ["-interpolate", method] : []),
        ...(placement === "reset" ? ["+interpolate"] : []),
        ...(placement === "override" ? ["-interpolate", "Bilinear"] : []),
        "-hald-clut", "-depth", "8", "rgb:/out"];
    {
        expect(runMagickCliSync(args, files))
            .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    }
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(["source", "reset", "override"].includes(placement) ? "dfcfbf" : sampled);
});
