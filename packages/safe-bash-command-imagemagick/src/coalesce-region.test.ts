import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI clears the input region on coalesced frames.

for (const operation of [["-coalesce"], ["-layers", "coalesce"]])
it.each([
    { name: "second input region", regionFrame: 1, clear: false },
    { name: "first input region", regionFrame: 0, clear: false },
    { name: "explicitly cleared region", regionFrame: 1, clear: true },
    { name: "no input region", regionFrame: -1, clear: false },
])(`sync ${operation.join(" ")}: $name`, async ({ regionFrame, clear }) => {
    const region = ["-region", "1x1+1+0"];
    const argv = ["-size", "2x1", "-respect-parentheses",
        "(", "xc:#ff000080", ...(regionFrame === 0 ? region : []), ")",
        "(", "xc:#0000ff80", ...(regionFrame === 1 ? region : []), ")", ...operation,
        "-delete", regionFrame === 0 ? "1" : "0", ...(clear ? ["+region"] : []),
        "-evaluate", "set", "0", "+region", "-depth", "8", "rgba:-"];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
    expect(Buffer.from(bytes).toString("hex")).toBe("0000000000000000");
});
