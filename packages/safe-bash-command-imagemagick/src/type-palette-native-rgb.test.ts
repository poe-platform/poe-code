import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI retains the working RGB colorspace after -type.

    for (const type of ["Palette", "PaletteAlpha"]) {
        for (const space of ["DisplayP3", "Adobe98", "ProPhoto", "sRGB"]) {
            it.each(["info", "rgba"])(`sync: ${type} retains ${space} for %s output`, async output => {

                const files = new Map<string, Uint8Array>();
                const argv = ["xc:#b0305070", "-colorspace", space, "-type", type,
                    ...(output === "info" ? ["-format", "%[colorspace]"] : ["-colorspace", "sRGB", "-depth", "8"]), `${output}:/out`];

                const result = runMagickCliSync(argv, files);
                expect(result.stderr).toBe("");
                expect(result.exitCode).toBe(0);
                const bytes = files.get("/out")!;
                expect(Buffer.from(bytes).toString(output === "info" ? "utf8" : "hex")).toBe(
                    output === "info" ? space : type === "PaletteAlpha" ? "b0305070" : "b03050ff");
            });
        }
    }
    it.each([
        { space: "DisplayP3", type: true, expected: "b03050708a3ba580" },
        { space: "DisplayP3", type: false, expected: "b03050708a3ba580" },
        { space: "sRGB", type: true, expected: "b03050708040a080" },
    ])(`sync: splice uses $space after palette conversion=$type`, async ({ space, type, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["xc:#b0305070", "-colorspace", space, ...(type ? ["-type", "PaletteAlpha"] : []),
            "-background", "#8040a080", "-splice", "1x0+1+0", "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

        const result = runMagickCliSync(argv, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
