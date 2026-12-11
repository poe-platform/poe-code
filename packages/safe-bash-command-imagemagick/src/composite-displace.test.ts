import { expect, it } from "vitest";

import { runCompositeCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI references, using identical PPM inputs.

for (const shorthand of [true, false])
it.each([
    { geometry: "1x0", hex: "656f796e7882939da7" },
    { geometry: "0x0", hex: "656f79838d97a1abb5" }
])(`sync: composite displacement $geometry, shorthand=${shorthand}`, async ({ geometry, hex }) => {
    const files = new Map([
        ["/left.ppm", new TextEncoder().encode("P3\n3 1\n255\n10 20 30  40 50 60  70 80 90\n")],
        ["/right.ppm", new TextEncoder().encode("P3\n3 1\n255\n101 111 121  131 141 151  161 171 181\n")],
        ["/out.raw", new TextEncoder().encode("KEEP")]
    ]);

    const argv = [
        ...(shorthand ? ["-displace", geometry] : ["-compose", "Displace", "-define", `compose:args=${geometry}`]),
        "/left.ppm", "/right.ppm", "rgb:/out.raw"
    ];

    const stdout = "", stderr = "";

    const result = runCompositeCliSync(argv, files);
    expect("stderr" in result ? result.stderr : stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect("stdout" in result ? result.stdout : stdout).toBe("");
    const output = files.get("/out.raw")!;
    expect(Buffer.from(output).toString("hex")).toBe(hex);
});
