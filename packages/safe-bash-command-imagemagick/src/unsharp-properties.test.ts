import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, with the same inline two-pixel input.

it.each([
    [[], "0x%[fx:1+1]+0.1+0", "4d3d5effa38392ff"],
    [["-set", "option:spread", "2"], "0x%[option:spread]", "30264dffc09aa3ff"],
    [["-set", "spread", "2"], "0x%[spread]", "30264dffc09aa3ff"],
    [[], "0x%[fx:w]+0.1+0", "4d3d5effa38392ff"],
    [["-set", "option:spread", "bad"], "0x%[option:spread]", undefined]
] as const)(`expands unsharp geometry before parsing (sync): %j %s`, async (settings, geometry, expected) => {
    const sentinel = new Uint8Array([1, 2, 3]);

    const files = new Map([["/out", sentinel]]);

    const argv = ["xc:#504060", "xc:#a08090", "+append", ...settings, "-unsharp", geometry, "-depth", "8", "rgba:/out"];

    const stderr = "";
    const result = runMagickCliSync(argv, files);
    const diagnostic = typeof result.stderr === "string" ? result.stderr : stderr;
    expect(result.exitCode, diagnostic).toBe(expected === undefined ? 1 : 0);
    const bytes = files.get("/out")!;
    if (expected === undefined) {
        expect(diagnostic).toContain("Invalid unsharp geometry");
        expect(bytes).toEqual(sentinel);
    } else {
        expect(diagnostic).toBe("");
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    }
});
