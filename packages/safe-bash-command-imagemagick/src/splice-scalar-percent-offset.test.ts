import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { geometry: "30%+1+0", dimensions: "6x2", pixels: "ff0000".repeat(9) + "1234568badcffedcba" },
        { geometry: "3x1+0+0", dimensions: "6x2", pixels: "ff0000".repeat(9) + "1234568badcffedcba" },
        { geometry: "30%", dimensions: "4x1", pixels: "ff00001234568badcffedcba" },
        { geometry: "1+1+0", dimensions: "", pixels: "" },
    ])(`handles scalar percentage splice offsets (sync): $geometry`, async ({ geometry, dimensions, pixels }) => {
        for (const format of ["rgb", "info"]) {

            const files = new Map<string, Uint8Array>();
            const argv = ["xc:#123456", "xc:#8badcf", "xc:#fedcba", "+append", "-background", "red",
                "-splice", geometry, "-depth", "8", "-format", "%wx%h", `${format}:${"/out"}`];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(dimensions ? 0 : 1);
            const output = dimensions
                ? files.get("/out")! : new Uint8Array();
            expect(format === "rgb" ? Buffer.from(output).toString("hex") : new TextDecoder().decode(output))
                .toBe(format === "rgb" ? pixels : dimensions);
            expect(result.stderr).toContain(dimensions ? "" : "invalid argument for option '-splice'");
        }
    });
