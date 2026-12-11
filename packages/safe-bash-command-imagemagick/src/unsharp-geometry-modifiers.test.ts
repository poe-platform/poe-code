import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: geometry decorations leave the pixel result unchanged.

it.each([
    "0x2+0.1+0", "(0x2+0.1+0)", "0x2+0.1+0!", "0x2+0.1+0%",
    "0x2+0.1+0<", "0x2+0.1+0>", "0x2+0.1+0^", "0x2+0.1+0@", "0x2+0.1+0#",
    "(0x2+0.1+0)!%", "bad", "(bad)!%"
])(`handles unsharp geometry decorations (sync): %s`, async geometry => {

    const files = new Map<string, Uint8Array>();
    const argv = ["xc:#504060", "xc:#a08090", "+append", "-unsharp", geometry, "-depth", "8", "rgba:/out"];

    const stderr = "";
    const result = runMagickCliSync(argv, files);
    if (geometry.includes("bad")) {
        expect(result.exitCode).toBe(1);
        expect(typeof result.stderr === "string" ? result.stderr : stderr).toContain("Invalid unsharp geometry");
        expect(files.has("/out")).toBe(false);
        return;
    }
    expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
    expect(typeof result.stderr === "string" ? result.stderr : stderr).toBe("");
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString("hex")).toBe("4d3d5effa38392ff");
});
