import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: first-frame alpha traits affect later overlays.

for (const operation of [["-coalesce"], ["-layers", "Coalesce"]])
for (const output of ["rgba:-", "PNG32:-"])
it.each([
    { alpha: "Discrete", expected: "5500aaff" },
    { alpha: "Deactivate", expected: "0000ffff" },
    { alpha: "Associate", expected: "0000ffff" },
    { alpha: "Off", expected: "7f0080ff" },
    { alpha: undefined, expected: "5500aac0" },
])(`sync ${operation.join(" ")} ${output}: $alpha first frame`, async ({ alpha, expected }) => {
    const argv = ["-respect-parentheses", "(", "xc:#ff000080", ...(alpha ? ["-alpha", alpha] : []), ")",
        "(", "xc:#0000ff80", ")", ...operation, "-delete", "0", "-depth", "8", output];

    const result = runMagickCliSync(argv, new Map());
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
    expect(Buffer.from(output === "PNG32:-" ? decodeImage(bytes).data : bytes).toString("hex")).toBe(expected);
});
