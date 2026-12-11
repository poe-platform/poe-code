import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI RGBA8 output.

for (const direction of ["-append", "+append"])
it.each([
    { name: "mask before append", operations: ["-write-mask", "xc:white", direction], hex: "df9f4f7f" },
    { name: "mask after append", operations: [direction, "-write-mask", "xc:white"], hex: "36425180" },
    { name: "mask explicitly cleared", operations: ["-write-mask", "xc:white", direction, "+write-mask"], hex: "df9f4f7f" },
    { name: "without mask", operations: [direction], hex: "df9f4f7f" },
])(`sync ${direction}: $name`, async ({ operations, hex }) => {

    const files = new Map<string, Uint8Array>();
    const keep = new TextEncoder().encode("KEEP");

    files.set("/out", keep);
    const argv = ["xc:#2060b080", ...operations, "-negate", "-depth", "8", "rgba:/out"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString("hex")).toBe(hex);
});
