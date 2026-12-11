import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI warns and preserves the image for both geometries.

    for (const operation of ["-chop", "-shave"]) {
        for (const format of ["info", "rgba"]) {
            it.each(["-", "3x2", "+"])(`handles ${operation} %s writing ${format} (sync)`, async geometry => {
                const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

                const argv = ["-size", "3x2", "xc:red", operation, geometry,
                    "-format", "%wx%h", "-depth", "8", `${format}:/out`];

                const result = runMagickCliSync(argv, files);
                const output = files.get("/out")!;
                const diagnostic = result.stderr;
                if (geometry === "+") {
                    expect(result.exitCode).toBe(1);
                    expect(diagnostic).toContain(`invalid argument for option '${operation}': +`);
                    expect(new TextDecoder().decode(output)).toBe("KEEP");
                } else {
                    expect(result.exitCode).toBe(0);
                    expect(diagnostic).toBe(`magick: geometry does not contain image '${operation === "-shave" ? "red" : geometry}'\n`);
                    expect(output).toEqual(format === "info"
                        ? new TextEncoder().encode("3x2")
                        : Uint8Array.from({ length: 24 }, (_, index) => index % 4 === 0 || index % 4 === 3 ? 255 : 0));
                }
            });
        }
    }
