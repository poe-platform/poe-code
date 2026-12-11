import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI retains the blue rectangle in all cases.

    it.each([
        { fuzz: "0", explicit: true },
        { fuzz: "1%", explicit: true },
        { fuzz: "0", explicit: false },
    ])(`sync: HWB percentage trim fuzz=$fuzz explicit=$explicit`, async ({ fuzz, explicit }) => {
        for (const bounds of [false, true]) {
            const keep = new TextEncoder().encode("KEEP");
            const files = new Map([["/out", keep]]);

            const argv = ["-size", "5x5", "xc:red", "-fill", "blue", "-draw", "rectangle 2,2 3,3",
                "-colorspace", "HWB", "-fuzz", fuzz, "-define", "trim:percent-background=90",
                ...(explicit ? ["-define", "trim:background-color=red"] : []),
                ...(bounds ? [] : ["-trim"]), "-format", bounds ? "%@" : "%wx%h %g", "info:/out"];

            const result = runMagickCliSync(argv, files);
            const output = files.get("/out")!;
            expect(new TextDecoder().decode(output)).toBe(bounds ? "2x2+2+2" : "2x2 5x5+2+2");
            expect({ ...result }).toEqual({
                exitCode: 0, stdout: "", stderr: "",
            });
        }
    });
