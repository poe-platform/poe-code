import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI with the same inline translucent pixels.

it.each([
    [[], "0x1", "2c234b6fad8a98d1"],
    [[], "0x2", "17123e67b28f9bd9"],
    [[], "%[fx:0]x2", "17123e67b28f9bd9"],
    [["-set", "option:s", "2"], "0x%[option:s]", "17123e67b28f9bd9"],
    [["-set", "spread", "2"], "0x%[spread]", "17123e67b28f9bd9"],
    [[], "0x%[fx:w]", "17123e67b28f9bd9"],
    [["-set", "option:s", "(0,2)"], "%[option:s]", "17123e67b28f9bd9"],
] as const)(`expands sharpen geometry before parsing (sync): %j %s`, async (settings, geometry, expected) => {

    const files = new Map<string, Uint8Array>();
    const argv = ["xc:#50406080", "xc:#a08090c0", "+append", ...settings, "-sharpen", geometry, "-depth", "8", "rgba:/out"];

    const stderr = "";
    const result = runMagickCliSync(argv, files);
    const diagnostic = typeof result.stderr === "string" ? result.stderr : stderr;
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe("");
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});
