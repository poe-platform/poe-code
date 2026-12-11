import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: posterize produces PseudoClass; subsequent
// red-channel solarize updates the whole colormap, yielding opaque black.
const source = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAwAAAAICAIAAABChommAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRAD/AP8A/6C9p5MAAAAldEVYdGRhdGU6Y3JlYXRlADIwMjYtMTEtMDdUMjM6MjI6MDUrMDA6MDBjFJEhAAAAJXRFWHRkYXRlOm1vZGlmeQAyMDI2LTExLTA3VDIzOjIyOjA1KzAwOjAwEkkpnQAAACh0RVh0ZGF0ZTp0aW1lc3RhbXAAMjAyNi0xMS0wN1QyMzoyMjowNSswMDowMEVcCEIAAAAZSURBVBjTY1TN23773bt3eDHTeyLA8FYEAOvcCrCvb6/xAAAAAElFTkSuQmCC", "base64");

    it.each([
        ["+dither", "-posterize", "2"],
        ["+dither", "-posterize", "%[fx:1+1]"],
        ["-posterize", "2"],
        ["-dither", "FloydSteinberg", "-posterize", "2"]
    ])(`sync: retains indexed working pixels after %j`, async (...operation) => {
        const files = new Map<string, Uint8Array>([["/rgb.png", source]]);

        const args = ["/rgb.png", ...operation, "-channel", "R", "-solarize", "40%", "+channel",
            "-write", "PNG32:/out.png", "-format", "%r", "info:"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out.png")!;
        expect([...decodeImage(output).data]).toEqual(Array.from({ length: 12 * 8 }, () => [0, 0, 0, 255]).flat());
        expect((result.stdout)).toContain("PseudoClass");
    });

    it(`sync: depth reduction keeps direct working pixels`, async () => {
        const files = new Map<string, Uint8Array>([["/rgb.png", source]]);

        const args = ["/rgb.png", "-depth", "1", "-format", "%r", "info:"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect((result.stdout)).toContain("DirectClass");
    });
