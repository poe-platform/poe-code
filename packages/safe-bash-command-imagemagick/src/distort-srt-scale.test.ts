import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

{

    async function run(args: string[]) {

        const keep = new TextEncoder().encode("KEEP");

        const files = new Map([["/out.png", keep]]);

        const result = runMagickCliSync(args, files);
        expect(files.get("/out.png")).toEqual(keep);
        return { ...result };
    }

    // Native ImageMagick 7.1.2 rejects zero scales in every SRT argument form.
    for (const operator of ["-distort", "+distort"])
    it.each(["0,30", "-0,30", "0,0,0,30", "0,0,1,0,0", "0,0,0,1,0", "0,0,0,30,1,1", "0,0,0,1,0,1,1", "0,0,1,0,0,1,1"])(
        `sync: rejects ${operator} SRT %s without output`, async coefficients => {
            const result = await run(["-size", "3x2", "xc:red", "-filter", "point", "-virtual-pixel", "tile", operator, "SRT", coefficients, "-write", "/out.png", "-format", "%wx%h|%g", "info:-"]);
            expect(result.exitCode).toBe(1);
            expect(result.stdout).toBe("");
            expect(result.stderr).toContain("invalid argument for option ScaleRotateTranslate : 'Zero Scale Given'");
        }
    );

    it(`sync: rejects the long SRT method name on a single pixel`, async () => {
        const result = await run(["xc:red", "-distort", "ScaleRotateTranslate", "0,30", "-format", "%wx%h", "info:-"]);
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("Zero Scale Given");
    });

    it.each([
        ["1x1", "-distort", "0", "%wx%h", "1x1"],
        ["3x2", "-distort", "1,0", "%wx%h|%g", "3x2|3x2+0+0"],
        ["3x2", "+distort", "0,0,1,1,0", "%wx%h|%g", "5x4|5x4-1-1"],
        ["3x2", "-distort", "0,0,0", "%wx%h|%g", "3x2|3x2+0+0"],
        ["3x2", "-distort", "0,0,-1,1,0", "%wx%h|%g", "3x2|3x2+0+0"]
    ])(`sync: preserves valid %s %s SRT %s`, async (size, operator, coefficients, format, expected) => {
        const result = await run(["-size", size, "xc:red", "-filter", "point", "-virtual-pixel", "tile", operator, "SRT", coefficients, "-format", format, "info:-"]);
        expect(result).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    });

}
