import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: cycling preserves mapped RGB and disables alpha.

for (const { name, input, expected } of [
    {
        name: "mapped colors",
        input: ["(", "xc:#173e5970", "xc:#b56829cf", "+append", ")", "(", "xc:#7258b433", "xc:#2ba761cf", "+append", ")", "-clut", "-cycle", "1"],
        expected: "31b192c29041ffff5dfe853a7b9dffff",
    },
    {
        name: "uncycled mapping",
        input: ["(", "xc:#173e5970", "xc:#b56829cf", "+append", ")", "(", "xc:#7258b433", "xc:#2ba761cf", "+append", ")", "-clut"],
        expected: "5dfe853a7b9d77fc31b192c29041b254",
    },
    {
        name: "explicit mapped colors",
        input: ["xc:#5dfe853a7b9d77fc", "xc:#31b192c29041b254", "+append", "-cycle", "1"],
        expected: "31b192c29041ffff5dfe853a7b9dffff",
    },
])
it(`retains 16-bit ${name} (sync)`, async () => {
    const argv = [...input, "-depth", "16", "-endian", "MSB", `rgba:${"/out"}`];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const actual = Buffer.from(files.get("/out")!).toString("hex");
    expect(actual).toBe(expected);
});
