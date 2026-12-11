import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: A,B,A with B a quarter quantum above A.

for (const fractional of [true, false])
for (const fuzz of ["0", "1%"])
it.each([
    { operation: ["-draw", "color 0,0 replace"], pixel: "ff000080", global: true },
    { operation: ["-draw", "color 0,0 floodfill"], pixel: "ff000080", global: false },
    { operation: ["-draw", "alpha 0,0 replace"], pixel: "77889980", global: true },
    { operation: ["-draw", "alpha 0,0 floodfill"], pixel: "77889980", global: false },
    { operation: ["-fill", "red", "-floodfill", "+0+0", "#778899"], pixel: "ff0000ff", global: false },
])(`sync: $operation selects matching regions (fractional=${fractional}, fuzz=${fuzz})`, async ({ operation, pixel, global }) => {
    const argv = [
        ...(fractional
            ? ["-size", "1x1", "xc:#778899", "(", "+clone", "-channel", "B", "-evaluate", "add", "0.25", "+channel", ")"]
            : ["xc:#777788889999", "xc:#7777888899b9"]),
        "+append", "xc:#778899", "+append", "-fuzz", fuzz,
        "-fill", "rgba(255,0,0,0.5)", ...operation, "-depth", "8", "rgba:-",
    ];

    const files = new Map<string, Uint8Array>();
    const stdout: Uint8Array[] = [];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
    expect(Buffer.from(bytes).toString("hex")).toBe(fuzz === "1%"
        ? pixel.repeat(3) : pixel + "778899ff" + (global ? pixel : "778899ff"));
});
