import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7: zero-height bands use the virtual page for gravity placement.

    for (const gravity of ["SouthEast", "South", "SouthWest"]) {
        it.each([
            { page: "2x2", offset: "-2", valid: true },
            { page: "2x2", offset: "-3", valid: true },
            { page: "2x2", offset: "-4", valid: false },
            { page: "2x3", offset: "-3", valid: true },
            { page: "2x3", offset: "-4", valid: false },
            { page: "2x1", offset: "-2", valid: false },
            { page: "8x1", offset: "-2", valid: false },
            { page: "2x2", offset: "+0", valid: true },
        ])(`places column splice on page $page with offset $offset (sync, ${gravity})`, async ({ page, offset, valid }) => {
            for (const format of ["rgb", "info"]) {

                const files = new Map<string, Uint8Array>();
                const argv = ["-size", "2x1", "xc:navy", "-background", "red", "-repage", page,
                    "-gravity", gravity, "-splice", `1x0+0${offset}`, "-depth", "8", "-format", "%wx%h %g",
                    `${format}:${"/out"}`];

                const result = runMagickCliSync(argv, files);
                expect(result.exitCode).toBe(valid ? 0 : 1);
                const error = result.stderr;
                if (!valid) {
                    expect(error).toContain("pixels are not authentic");
                    expect(result.stdout).toBe("");
                    continue;
                }
                expect(error).toBe("");
                const output = files.get("/out")!;
                expect(format === "rgb" ? Buffer.from(output).toString("hex") : new TextDecoder().decode(output))
                    .toBe(format === "rgb" ? gravity === "SouthEast" ? "000080000080ff0000" : "ff0000000080000080"
                        : `3x1 3x${page.slice(2)}+0+0`);
            }
        });
    }
