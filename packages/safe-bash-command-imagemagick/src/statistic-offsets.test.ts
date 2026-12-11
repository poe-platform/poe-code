import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: offsets require explicit window dimensions.
const input = Uint8Array.from([
    ...new TextEncoder().encode("P6\n5 1\n255\n"),
    3, 112, 200, 81, 25, 149, 221, 112, 50, 98, 80, 70, 11, 31, 240,
]);
const expected = "51517070c8c8ffffdddd7070c8c8ffffdddd70709595ffffdddd7070f0f0ffff62625050f0f0ffff";

it.each(["+2+1", "-2+1", "3x1+2+1", "3x1"])(`sync: validates statistic offsets %s before replacing output`, async geometry => {
    const keep = new TextEncoder().encode("KEEP");
    const files = new Map([["/byte.ppm", input], ["/out.png", keep]]);

    const args = ["/byte.ppm", "-statistic", "Maximum", geometry, "PNG64:/out.png"];
    let stderr = "";
    const result = runMagickCliSync(args, files);
    if (typeof result.stderr === "string") stderr = result.stderr;
    const output = files.get("/out.png")!;
    if (geometry.startsWith("3")) {
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        const decoded = decodeImage(output);
        expect([decoded.width, decoded.height]).toEqual([5, 1]);
        expect(decoded.data16).toBeDefined();
        expect(Array.from(decoded.data16!, value => value.toString(16).padStart(4, "0")).join("")).toBe(expected);
    } else {
        expect(result.exitCode).toBe(1);
        expect(output).toEqual(keep);
        expect(stderr).toContain("invalid argument for option '-statistic'");
        expect(stderr).toContain(geometry);
    }
});
