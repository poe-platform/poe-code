import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: parsed backgrounds have no reference fuzz;
// inferred corner colors inherit the image fuzz.

    it.each([
        { background: "#333333", fuzz: "20%", explicit: true, empty: false },
        { background: "#005544", fuzz: "30%", explicit: true, empty: false },
        { background: "red", fuzz: "30%", explicit: true, empty: false },
        { background: "#333333", fuzz: "20%", explicit: false, empty: true },
        { background: "#333333", fuzz: "5%", explicit: true, empty: false },
        { background: "#333333", fuzz: "40%", explicit: true, empty: true },
    ])(`sync: percentage trim background=$background fuzz=$fuzz explicit=$explicit`, async ({ background, fuzz, explicit, empty }) => {
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["/out", keep]]);

        const argv = [`xc:${background}`, "xc:#803060", `xc:${background}`, "+append", "-fuzz", fuzz,
            "-define", "trim:percent-background=50",
            ...(explicit ? ["-define", `trim:background-color=${background}`] : []),
            "-trim", "-format", "%wx%h|%g", "info:/out"];

        const result = runMagickCliSync(argv, files);
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(empty ? "1x1|3x1-1-1" : "1x1|3x1+1+0");
        expect({ ...result }).toEqual({
            exitCode: 0, stdout: "", stderr: empty ? `magick: geometry does not contain image '${background}'\n` : "",
        });
    });
