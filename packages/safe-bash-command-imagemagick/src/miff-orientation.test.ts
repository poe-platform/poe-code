import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

// Uncompressed MIFF equivalent of ImageMagick 7.1.2-35 Q16-HDRI:
// magick -size 4x2 -depth 8 rgba:i.rgba -orient RightTop -compress None orient.miff
const pixels = "1234abcdff0080ff1234abcd55660080".repeat(2);
const rotated = "1234abcd1234abcdff0080ffff0080ff1234abcd1234abcd5566008055660080";
function fixture(orientation: string) {
    return new Uint8Array([
        ...new TextEncoder().encode(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=4 rows=2 depth=8\ncolorspace=sRGB compression=None\n${orientation ? `orientation=${orientation}` : ""}\n\f\n:\x1a`),
        ...Buffer.from(pixels, "hex")
    ]);
}

    it.each(["", "Undefined", "TopLeft", "TopRight", "BottomRight", "BottomLeft", "LeftTop", "RightTop", "RightBottom", "LeftBottom"])(
        `reports MIFF orientation %s (sync)`, async orientation => {
            const input = fixture(orientation), files = new Map([["/in.miff", input]]);

            const args = ["/in.miff", "-format", "%[orientation]", "info:"];

            const result = runMagickCliSync(args, files);
            expect({ ...result }).toMatchObject({ exitCode: 0, stdout: orientation || "Undefined", stderr: "" });
        }
    );

    for (const format of ["rgba", "PNG64"]) for (const autoOrient of [false, true]) {
        it.each(["", "Undefined", "RightTop"])(`preserves MIFF samples for orientation %s, auto-orient=${autoOrient}, ${format} (sync)`, async orientation => {
            const input = fixture(orientation), keep = new TextEncoder().encode("KEEP");
            const files = new Map([["/in.miff", input], ["/out", keep]]);

            const args = ["/in.miff", ...(autoOrient ? ["-auto-orient"] : []), "-depth", "8", `${format}:/out`];

            const result = runMagickCliSync(args, files);
            expect({ ...result }).toMatchObject({ exitCode: 0, stderr: "" });
            const output = files.get("/out")!;
            const rotate = autoOrient && orientation === "RightTop", expected = Buffer.from(rotate ? rotated : pixels, "hex");
            if (format === "rgba") expect([...output]).toEqual([...expected]);
            else {
                const image = decodeImage(output);
                expect(image).toMatchObject({ width: rotate ? 2 : 4, height: rotate ? 4 : 2 });
                expect([...image.data16!]).toEqual([...expected].map(value => value * 257));
            }
        });
    }
