import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, row-major RGBA8 (including hidden RGB).

it.each([
    ["Clear", "24045c10c12a89f4c11e3b88ea34558fcdf926a8c1008cd08cc33bc71407c774"],
    ["Over", "8afa5d6cceff8ef337955287c79b91c44bc9557c40fd782c7b8559265091b121"]
])(`matches native vignette compose=%s (sync)`, async (compose, hash) => {
    const files = new Map<string, Uint8Array>();

    const argv = ["-size", "7x5", "xc:#3169af80", "-background", "#b4502060", "-compose", compose,
        "-vignette", "0x1+1+1", "-depth", "8", "rgba:/output.raw"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/output.raw")!;
    expect(output).toHaveLength(7 * 5 * 4);
    if (compose === "Clear") expect(output).toEqual(new Uint8Array(7 * 5 * 4));
    expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
});
