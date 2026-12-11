import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, seed 42, raw RGBA in MSB order.

it.each([
    { colors: ["#119955", "#18256f"], cluster: true, depth: "8", expected: "155f62ff155f62ff" },
    { colors: ["#119955", "#18256f"], cluster: true, depth: "16", expected: "14955f5f6262ffff14955f5f6262ffff" },
    { colors: ["black", "#010203"], cluster: true, depth: "16", expected: "008101010182ffff008101010182ffff" },
    { colors: ["#119955", "#18256f"], cluster: false, depth: "8", expected: "119955ff18256fff" },
])(`sync: rounds native kmeans palette samples ($colors, cluster=$cluster, depth=$depth)`, async ({ colors, cluster, depth, expected }) => {
    const argv = ["-seed", "42", ...colors.map(color => `xc:${color}`), "+append",
        ...(cluster ? ["-kmeans", "1"] : []), "-depth", depth, "-endian", "MSB"];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync([...argv, "rgba:out"], files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect((Buffer.from(files.get("out")!)).toString("hex")).toBe(expected);
});
