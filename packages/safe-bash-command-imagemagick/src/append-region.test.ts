import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI RGBA8 output.

it.each([
    { name: "vertical append clears region", operations: ["-append"], hex: "7fbf3f7f".repeat(6) },
    { name: "horizontal append clears region", operations: ["+append"], hex: "7fbf3f7f".repeat(6) },
    { name: "without append preserves region", operations: [], hex: "7fbf3f7f" + "483c5480".repeat(5) },
    { name: "vertical append with explicitly cleared region", operations: ["-append", "+region"], hex: "7fbf3f7f".repeat(6) },
    { name: "horizontal append with explicitly cleared region", operations: ["+append", "+region"], hex: "7fbf3f7f".repeat(6) },
])(`sync: $name`, async ({ operations, hex }) => {

    const files = new Map<string, Uint8Array>();
    const keep = new TextEncoder().encode("KEEP");

    files.set("/out", keep);
    const argv = ["(", "-size", "2x3", "xc:#8040c080", "-region", "1x1+0+0", ")",
        ...operations, "-negate", "-depth", "8", "rgba:/out"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString("hex")).toBe(hex);
});
