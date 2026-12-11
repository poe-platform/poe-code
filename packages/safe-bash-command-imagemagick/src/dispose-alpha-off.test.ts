import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: transparent canvas margin and opaque source colors.

for (const depth of [8, 16])
for (const [color, rgba8, rgba16] of [
    ["#33669980", "336699ff", "333366669999ffff"],
    ["#123456789abc8000", "12569aff", "123456789abcffff"],
] as const)
it.each([
    { name: "alpha disabled", alpha: ["-alpha", "off"], dispose: true },
    { name: "alpha reactivated", alpha: ["-alpha", "off", "-alpha", "on"], dispose: true },
    { name: "without disposal", alpha: ["-alpha", "off"], dispose: false },
])(`sync, depth ${depth}, ${color}: $name preserves opaque source colors`, async ({ alpha, dispose }) => {
    const argv = ["(", "-size", "2x1", `xc:${color}`, ...alpha, "-repage", "3x1+1+0", ")",
        ...(dispose ? ["-layers", "Dispose"] : []), "-depth", String(depth), "-endian", "MSB", "rgba:-"];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
    const margin = depth === 8 ? "ffffff00" : "ffffffffffff0000";
    const pixel = depth === 8 ? rgba8 : rgba16;
    expect(Buffer.from(bytes).toString("hex")).toBe((dispose ? margin : "") + pixel.repeat(2));
});
