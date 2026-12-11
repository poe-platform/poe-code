import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI. A one-pixel destination isolates map opacity
// from coordinate sampling; 16-bit output also checks fractional working alpha.
const cases = [
    { destination: "red", map: "#80808080", alpha: [], depth: "8", expected: "ff000080" },
    { destination: "#ff000080", map: "#80808080", alpha: [], depth: "8", expected: "ff000040" },
    { destination: "red", map: "#80808000", alpha: [], depth: "8", expected: "ff000000" },
    { destination: "red", map: "#808080ff", alpha: [], depth: "8", expected: "ff0000ff" },
    { destination: "red", map: "#80808080", alpha: ["-alpha", "off"], depth: "8", expected: "ff0000ff" },
    { destination: "#ff000080", map: "#80808080", alpha: [], depth: "16", expected: "ffff000000004081" },
];

    for (const compose of ["Displace", "Distort"]) {
        for (const operation of [["-flatten"], ["-layers", "merge"]]) {
            it.each(cases)(`sync ${compose} ${operation.join(" ")} $destination $map $alpha depth=$depth`, async ({ destination, map, alpha, depth, expected }) => {
                const argv = ["-respect-parentheses", `xc:${destination}`, "(", `xc:${map}`, ...alpha,
                    "-compose", compose, ")", "-background", "none", ...operation,
                    "-depth", depth, "-endian", "MSB", "rgba:/out"];

                const files = new Map<string, Uint8Array>();

                const result = runMagickCliSync(argv, files);
                expect(result.exitCode).toBe(0);
                expect(result.stderr).toBe("");
                const output = Buffer.from(files.get("/out")!).toString("hex");
                expect(output).toBe(expected);
            });
        }
    }
