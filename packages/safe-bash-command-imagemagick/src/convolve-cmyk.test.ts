import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, exact raw CMYK stdout bytes.

it.each([
    { name: "no convolution", selection: [], kernel: undefined, expected: "000000ff00000000" },
    { name: "identity", selection: [], kernel: "0,0,0,0,1,0,0,0,0", expected: "000000ff00000000" },
    { name: "default channels", selection: [], kernel: "0,0,0,1,1,1,0,0,0", expected: "000000aa00000055" },
    { name: "explicit default", selection: ["-channel", "Default"], kernel: "0,0,0,1,1,1,0,0,0", expected: "000000aa00000055" },
    { name: "black only", selection: ["-channel", "K"], kernel: "0,0,0,1,1,1,0,0,0", expected: "000000aa00000055" },
    { name: "exclude black", selection: ["-channel", "CMY"], kernel: "0,0,0,1,1,1,0,0,0", expected: "000000ff00000000" },
    { name: "reset channels", selection: ["-channel", "CMY", "+channel"], kernel: "0,0,0,1,1,1,0,0,0", expected: "000000aa00000055" },
])(`convolves CMYK black ink (sync, $name)`, async ({ selection, kernel, expected }) => {
    const files = new Map<string, Uint8Array>();

    const args = ["xc:black", "xc:white", "+append", "-colorspace", "CMYK", ...selection,
        ...(kernel ? ["-convolve", kernel] : []), "-depth", "8", "cmyk:-"];
    const stdout = "";
    const result = runMagickCliSync(args, files);
    expect(result.exitCode, String(result.stderr)).toBe(0);
    expect(result.stderr).toBe("");
    expect("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array
        ? Buffer.from(result.stdoutBytes).toString("hex") : stdout).toBe(expected);
});
