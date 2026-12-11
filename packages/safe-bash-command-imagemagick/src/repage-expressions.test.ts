import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: repage evaluates each frame against the live list.
const frames = ["-size", "4x3", "xc:red", "-crop", "3x2+1+1", "-size", "5x2", "xc:blue"];
const info = ["-format", "%wx%h|%g;", "info:/out"];
const crop = ["-crop", "1x1+0+0", "-depth", "8", "rgba:/out"];

    it.each([
        { geometry: "6x3+%[fx:t]+0", tail: info, expected: "3x2|6x3+0+0;5x2|6x3+1+0;" },
        { geometry: "%[fx:n+4]x3", tail: ["-background", "black", "-flatten", ...info], expected: "6x3|6x3+0+0;" },
        { geometry: "%nx3", tail: info, expected: "3x2|2x3+1+1;5x2|2x3+0+0;" },
        { geometry: "%[fx:u[1].w]x3", tail: info, expected: "3x2|5x3+1+1;5x2|5x3+0+0;" },
        { geometry: "%[fx:u[0].page.width+2]x3", tail: info, expected: "3x2|6x3+1+1;5x2|8x3+0+0;" },
        { geometry: "%[fx:w+1]x3", tail: info, expected: "3x2|4x3+1+1;5x2|6x3+0+0;" },
        { geometry: "6x3+%[fx:t]+0", tail: crop, expected: [255, 0, 0, 255, 255, 255, 255, 0] },
        { geometry: "6x3+0+0", tail: crop, expected: [255, 0, 0, 255, 0, 0, 255, 255] },
    ])(`sync: repage $geometry followed by $tail`, async ({ geometry, tail, expected }) => {
        const files = new Map<string, Uint8Array>();

        const args = [...frames, "-repage", geometry, ...tail];

        const stderr = "";
        const result = runMagickCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const output = files.get("/out")!;
        expect(typeof expected === "string" ? new TextDecoder().decode(output) : [...output]).toEqual(expected);
    });
