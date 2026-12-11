import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35: an explicit empty height clears the page height.

    it.each([
        ["6x", "3x2|6x0+1+1;", "6x2|6x2+0+0;"],
        ["6x0", "3x2|6x0+1+1;", "6x2|6x2+0+0;"],
        ["6", "3x2|6x3+1+1;", "6x3|6x3+0+0;"],
    ])(`distinguishes empty and omitted page heights for %s via sync`, async (geometry, page, flattened) => {
        for (const flatten of [false, true]) {
            const argv = ["-size", "4x3", "xc:red", "-crop", "3x2+1+1", "-set", "page", geometry,
                ...(flatten ? ["-background", "black", "-flatten"] : []), "-format", "%wx%h|%g;", "info:"];

            const files = new Map<string, Uint8Array>();
            const stderr = "";

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
            expect(result.stdout).toBe(flatten ? flattened : page);
        }
    });
