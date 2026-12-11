import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: six labeled pixels and a one-pixel translation.
const input = new TextEncoder().encode("P3\n3 2\n255\n255 0 0  0 255 0  0 0 255\n255 255 0  0 255 255  255 0 255\n");
const keep = new TextEncoder().encode("KEEP");
const translated = Buffer.from("000000ff000000ff00000000ffff0000ffff", "hex");

    it.each(["-", "/out.raw"].flatMap(destination => [
        { destination, operator: "-distort", method: "BogusDistortion", coefficients: "0", valid: false },
        { destination, operator: "+distort", method: "BogusDistortion", coefficients: "0", valid: false },
        { destination, operator: "-distort", method: "AffineProjection", coefficients: "1,0,0,1,1,0", valid: true },
    ]))(`handles $operator $method to $destination (sync)`, async ({ destination, operator, method, coefficients, valid }) => {
        const files = new Map([["/in.ppm", input], ["/out.raw", keep]]);

        const args = ["/in.ppm", "-virtual-pixel", "black", "-filter", "point", operator, method, coefficients,
            ...(destination === "-" ? ["-format", "%wx%h %g;", "-write", "info:"] : []), "-depth", "8", `rgb:${destination}`];

        const result = runMagickCliSync(args, files);
        const stdout = Buffer.concat([
            Buffer.from(typeof result.stdout === "string" ? result.stdout : ""),
            "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array(),
        ]);
        const output = files.get("/out.raw")!;
        expect(result.exitCode).toBe(valid ? 0 : 1);
        const error = result.stderr;
        if (valid) expect(error).toBe("");
        else {
            expect(error).toContain("unrecognized distortion method");
            expect(error).toContain(method);
        }
        expect(stdout).toEqual(valid && destination === "-"
            ? Buffer.concat([Buffer.from("3x2 3x2+0+0;"), translated]) : Buffer.alloc(0));
        expect(Buffer.from(output)).toEqual(valid && destination !== "-" ? translated : Buffer.from(keep));
    });
