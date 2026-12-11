import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI reference bytes.

it.each([
    { alpha: "off", fill: "black", operator: "-transparent", target: "red", expected: "ff000000" },
    { alpha: "deactivate", fill: "black", operator: "-transparent", target: "#ff000080", expected: "ff0000ff" },
    { alpha: "off", fill: "#0000ff40", operator: "-opaque", target: "red", expected: "0000ff40" },
    { alpha: "deactivate", fill: "#0000ff40", operator: "-opaque", target: "red", expected: "0000ff40" },
    { alpha: "discrete", fill: "#0000ff40", operator: "-opaque", target: "red", expected: "0000ff40" },
    { alpha: "deactivate", fill: "#0000ff40", operator: "+opaque", target: "#ff000080", expected: "0000ff40" },
    { alpha: "deactivate", fill: "#0000ff40", operator: "-opaque", target: "blue", expected: "ff0000ff" },
    { alpha: "deactivate", fill: "black", operator: "+transparent", target: "#ff000080", expected: "ff000000" },
    { alpha: "copy", fill: "#0000ff40", operator: "-opaque", target: "red", expected: "0000ff40" },
    { alpha: "copy", fill: "black", operator: "-transparent", target: "red", expected: "ff000000" },
    { alpha: undefined, fill: "black", operator: "-transparent", target: "red", expected: "ff000080" },
    { alpha: undefined, fill: "black", operator: "-transparent", target: "#ff000080", expected: "ff000000" },
    { alpha: "deactivate", fill: "blue", operator: "-opaque", target: "red", expected: "ff0000ff" },
])(`sync: alpha=$alpha fill=$fill $operator $target`, async ({ alpha, fill, operator, target, expected }) => {

    const files = new Map<string, Uint8Array>();
    const argv = ["xc:#ff000080", ...(alpha ? ["-alpha", alpha] : []), "-fill", fill, operator, target, "-depth", "8", "rgba:-"];
    const stdout: Uint8Array[] = [];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});
