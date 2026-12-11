import { expect, it } from "vitest";

import { runConvertCliSync, runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35: magick -list virtual-pixel.
const expected = `Background
Black
CheckerTile
Dither
Edge
Gray
HorizontalTile
HorizontalTileEdge
Mirror
None
Random
Tile
Transparent
VerticalTile
VerticalTileEdge
White
`;

for (const command of ["convert", "magick"] as const) {

        it(`${command} lists canonical virtual-pixel methods without input in sync`, async () => {
            const args = ["-list", "virtual-pixel"];
            const files = new Map<string, Uint8Array>();

            const result = (command === "convert" ? runConvertCliSync : runMagickCliSync)(args, files);
            expect(result).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
            expect(files.size).toBe(0);
        });

}
