import { expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast";

import { runCompareCliSync, runMagickCliSync } from "./index.js";

const input = encodeImage({
    width: 3, height: 2, data: Uint8Array.from([
        255, 0, 0, 255, 0, 0, 255, 255, 255, 0, 0, 255,
        255, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255
    ]),
    format: "tiff", space: "srgb", channels: 3, depth: "uchar", density: 72,
    hasAlpha: false, orientation: 6
}, { format: "tiff" }).data;

    it.each([
        { input: "/RightTop.tif", options: [], geometry: "1x1+8+8", after: [], format: "%wx%h %g %[orientation];", expected: "1x1 3x2-1-1 RightTop;" },
        { input: "/RightTop.tif", options: [], geometry: "1x1+8+8", after: ["-auto-orient"], format: "%wx%h %g %[orientation];", expected: "1x1 2x3+2-1 TopLeft;" },
        { input: "/RightTop.tif", options: [], geometry: "2x1+0+0", after: ["-auto-orient"], format: "%wx%h %g %[orientation];", expected: "1x2 2x3+1+0 TopLeft;" },
        { input: "/RightTop.tif[1x1+8+8]", options: [], geometry: "", after: ["-auto-orient"], format: "%wx%h %g %[orientation];", expected: "1x1 2x3+2-1 TopLeft;" },
        ...["1x1+8+8", "1x1+0+0"].flatMap(geometry => [
            { input: "xc:red", options: ["-set", "label", "first"], geometry, after: [], format: "%l;", expected: "first;" },
            { input: "xc:red", options: ["-set", "comment", "note"], geometry, after: [], format: "%[comment];", expected: "note;" },
            { input: "xc:red", options: ["-set", "dispose", "Previous"], geometry, after: [], format: "%D;", expected: "Previous;" },
            { input: "xc:red", options: ["-set", "profiletag", "abc"], geometry, after: [], format: "%[profiletag];", expected: "abc;" },
            { input: "xc:red", options: ["-set", "delay", "14"], geometry, after: [], format: "%T;", expected: "14;" }
        ])
    ])(`preserves $format after $geometry $after (sync)`, async test => {
        const files = new Map([["/RightTop.tif", input], ["/out", new TextEncoder().encode("KEEP")]]);

        const args = [test.input, ...test.options, ...(test.geometry ? ["-crop", test.geometry] : []), ...test.after, "-format", test.format, "info:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe(test.geometry === "1x1+8+8"
            ? "magick: geometry does not contain image '1x1+8+8'\n"
            : test.geometry === "" ? "magick: geometry does not contain image '/RightTop.tif'\n" : "");
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(test.expected);
    });

    it(`preserves missed-crop metadata in compare (sync)`, async () => {
        const files = new Map([["/RightTop.tif", input]]);

        const args = ["/RightTop.tif", "/RightTop.tif", "-set", "label", "first", "-set", "comment", "note",
            "-set", "profiletag", "abc", "-crop", "1x1+8+8", "-auto-orient",
            "-format", "%wx%h %g %[orientation];%l;%[comment];%[profiletag];", "null:"];
        const result = runCompareCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("1x1 2x3+2-1 TopLeft;first;note;abc;");
    });
