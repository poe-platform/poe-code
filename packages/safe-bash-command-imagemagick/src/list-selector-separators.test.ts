import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 rejects tabs/newlines and preserves the destination.

for (const operation of ["-clone", "-delete"])
it.each([
    { spec: "1\t2", valid: false },
    { spec: "1\n2", valid: false },
    { spec: "1\t-\n2", valid: false },
    { spec: "1 2", valid: true },
    { spec: "1,2", valid: true },
])(`sync: ${operation} validates separator in $spec before replacing output`, async ({ spec, valid }) => {
    const keep = new TextEncoder().encode("KEEP");

    const files = new Map([["/out", keep]]);
    const args = ["xc:red", "xc:lime", "xc:blue", "xc:white", operation, spec, "+append", "-depth", "8", "rgb:/out"];

    const result = runMagickCliSync(args, files);
    const output = files.get("/out")!;
    expect(result.exitCode, String(result.stderr)).toBe(valid ? 0 : 1);
    expect(Buffer.from(output).toString("hex")).toBe(valid
        ? operation === "-clone" ? "ff000000ff000000ffffffff00ff000000ff" : "ff0000ffffff"
        : Buffer.from(keep).toString("hex"));
});
