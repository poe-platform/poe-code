import { expect, it } from "vitest";

import { magnifyPixelSteps } from "./magnify-kernel.js";
import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: magnification repeats these translucent
// pixels without changing their sRGB round trip.

    for (const space of ["HSL", "Lab", "XYZ", "sRGB", "CMYK"]) {
        it.each([1, 2, 3])(`sync: magnifies ${space} working pixels by %s`, async factor => {
            const files = new Map<string, Uint8Array>();

            const args = ["xc:#204080c0", "xc:#a0403060", "+append", "-colorspace", space,
                ...(factor === 3 ? ["-define", "magnify:method=scale3x"] : []),
                ...(factor > 1 ? ["-magnify"] : []), "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];
            const stderr = "";
            const result = runConvertCliSync(args, files);
            expect(result.exitCode, stderr).toBe(0);
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe(("204080c0".repeat(factor) + "a0403060".repeat(factor)).repeat(factor));
        });
    }

// Exercise both sides of the bounded row reads without quantizing the
// working plane, including values outside the visible raster's range.
it.each(["scale2x", "scale3x"] as const)("%s retains working samples across row chunks", method => {
    const width = 1025, factor = method === "scale3x" ? 3 : 2;
    const pixel = [-0.125, 1.25, 0.375, 0.75];
    const hueSamples = Float64Array.from(Array.from({ length: width }, () => pixel).flat());
    const output = new Float64Array(width * factor * factor * 4);
    const steps = magnifyPixelSteps({ width, height: 1, space: "srgb", hasAlpha: true, hueSamples }, method, { r: 0, g: 0, b: 0, a: 255 });
    let next = steps.next();
    while (!next.done) {
        const request = next.value;
        if (request?.kind === "read") {
            const samples = hueSamples.slice(request.position, request.position + request.length);
            next = steps.next(new Uint8Array(samples.buffer));
        } else {
            if (request?.hue) output.set(new Float64Array(request.data.slice().buffer), request.position);
            next = steps.next();
        }
    }
    expect(output).toEqual(Float64Array.from(Array.from({ length: width * factor * factor }, () => pixel).flat()));
});

// ImageMagick 7.1.2-35 Q16-HDRI converts these inputs before magnification.

    for (const space of ["CMYK", "HSL", "sRGB"]) {
        it.each(["info", "raw"])(`sync: magnifies ${space} with native %s stdout`, async output => {
            const args = ["xc:#f0c814", "xc:#204090", "+append", "-colorspace", space, "-magnify",
                ...(output === "info" ? ["-format", "%[colorspace] %wx%h", "info:"]
                    : ["-depth", "8", space === "CMYK" ? "cmyk:-" : "rgb:-"])];

            const stderr = "";
            const result = runConvertCliSync(args, new Map());
            expect(result.exitCode, stderr).toBe(0);
            expect("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array
                ? Buffer.from(result.stdoutBytes).toString(output === "info" ? "utf8" : "hex")
                : result.stdout)
                .toBe(output === "info" ? "sRGB 4x2" : space === "CMYK"
                    ? "002bea0f002bea0fc68e006fc68e006f002bea0f002bea0fc68e006fc68e006f"
                    : "f0c814f0c814204090204090f0c814f0c814204090204090");
        });
    }

// Native retains RGB-compatible colorspaces, including linear and wide-gamut RGB.

    it.each(["RGB", "scRGB", "Gray", "LinearGray", "DisplayP3", "Adobe98", "ProPhoto"])(`sync: magnify preserves %s metadata`, async space => {

        const args = ["xc:#f0c814", "xc:#204090", "+append", "-colorspace", space, "-magnify",
            "-format", "%[colorspace] %wx%h", "info:"];
        const stderr = "";
        const result = runConvertCliSync(args, new Map());
        expect(result.exitCode, stderr).toBe(0);
        expect(result.stdout).toBe(`${space} 4x2`);
    });
