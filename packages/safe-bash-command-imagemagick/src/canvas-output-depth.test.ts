import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: inline canvases default to depth 16.

for (const operation of [["-append"], ["+append"], ["-smush", "0"], ["+smush", "0"],
    ["-flatten"], ["-mosaic"], ["-layers", "flatten"], ["-layers", "mosaic"], ["-layers", "merge"]])
it.each([
    { depth: undefined, output: "pam" },
    { depth: undefined, output: "info" },
    { depth: 16, output: "pam" },
    { depth: 8, output: "pam" }
])(`sync ${operation.join(" ")}: depth $depth, $output`, async ({ depth, output }) => {
    const argv = [...(depth === undefined ? [] : ["-depth", String(depth)]),
        "xc:#213234567890", "xc:#abcdef012345", ...operation,
        ...(output === "info" ? ["-format", "%z;"] : []), `${output}:-`];
    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes
            : new TextEncoder().encode(typeof result.stdout === "string" ? result.stdout : "");
    if (output === "info") {
        expect(new TextDecoder().decode(bytes)).toBe("16;");
        return;
    }
    const joined = operation[0]!.endsWith("append") || operation[0]!.endsWith("smush");
    const horizontal = operation[0]!.startsWith("+");
    const header = `P7\nWIDTH ${joined && horizontal ? 2 : 1}\nHEIGHT ${joined && !horizontal ? 2 : 1}\nDEPTH ${joined ? 3 : 4}\nMAXVAL ${depth === 8 ? 255 : 65535}\nTUPLTYPE ${joined ? "RGB" : "RGB_ALPHA"}\nENDHDR\n`;
    const raster = joined ? depth === 8 ? "213478abee23" : "213234567890abcdef012345"
        : depth === 8 ? "abee23ff" : "abcdef012345ffff";
    expect(Buffer.from(bytes)).toEqual(Buffer.concat([Buffer.from(header), Buffer.from(raster, "hex")]));
});
