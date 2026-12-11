import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAABCAIAAABYG7kIAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRAD/AP8A/6C9p5MAAAAldEVYdGRhdGU6Y3JlYXRlADIwMjYtMTEtMDhUMDI6MDU6NTMrMDA6MDBAhnLVAAAAJXRFWHRkYXRlOm1vZGlmeQAyMDI2LTExLTA4VDAyOjA1OjUzKzAwOjAwMdvKaQAAACh0RVh0ZGF0ZTp0aW1lc3RhbXAAMjAyNi0xMS0wOFQwMjowNTo1MyswMDowMGbO67YAAAAsSURBVAjXJcehEQAwDAMxlz00i2Gg95+wIER3epKAE0hie3clJWl7tQ3MzAc6ZAL/kFjY/QAAAABJRU5ErkJggg==", "base64");

    it.each([
        { value: "o3x3,4", before: true },
        { value: "o3x3,%[fx:w]", before: true },
        { value: "o3x3,4", before: false },
    ])(`sync: ordered dithering $value with before=$before preserves native behavior`, async ({ value, before }) => {
        const keep = new TextEncoder().encode("KEEP");

        const files = new Map<string, Uint8Array>([["/g.png", input], ["/o.png", keep]]);
        const argv = [...(before ? ["-ordered-dither", value, "/g.png"] : ["/g.png", "-ordered-dither", value]), "PNG24:/o.png"];

        let stderr = "";
        const result = runMagickCliSync(argv, files);
        stderr += result.stderr;
        const output = files.get("/o.png")!;
        expect(result.exitCode).toBe(before ? 1 : 0);
        if (before) {
            expect(stderr).toContain("no images found for operation '-ordered-dither'");
            expect(output).toEqual(keep);
        } else {
            // Native ImageMagick RGB8 ramp after o3x3,4 dithering.
            const levels = [0, 0, 0, 0, 0, 85, 85, 85, 85, 170, 170, 170, 255, 170, 255, 255];
            expect([...decodeImage(output).data]).toEqual(levels.flatMap(level => [level, level, level, 255]));
        }
    });
