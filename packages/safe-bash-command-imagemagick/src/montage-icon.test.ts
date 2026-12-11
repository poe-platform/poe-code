import { decodeImage } from "@poe-code/image-ast";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

for (const coder of ["icon", "ICON", "IcOn", "ICO"])
for (const destination of ["-", "/sheet.ico"])
it(`sync writes ${coder}:${destination} as an ICO montage`, async () => {
    const args = ["-size", "16x16", "xc:red", "xc:blue", "-tile", "2x1", "-geometry", "+0+0", `${coder}:${destination}`];

    const files = new Map<string, Uint8Array>();
    let output: Uint8Array;
    {
        const result = runMontageCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        output = destination === "-" ? result.stdoutBytes! : files.get(destination)!;
        if (destination !== "-") expect(result.stdout).toBe("");
    }
    const names = [...files.keys()];
    expect(names).toEqual(destination === "-" ? [] : [destination]);
    // Native ImageMagick emits one ICO directory entry containing the 32x16 sheet.
    expect(Array.from(output.slice(0, 8))).toEqual([0, 0, 1, 0, 1, 0, 32, 16]);
    const image = decodeImage(output);
    expect([image.width, image.height]).toEqual([32, 16]);
    for (const [x, rgba] of [[8, [255, 0, 0, 255]], [24, [0, 0, 255, 255]]] as const) {
        const offset = (8 * image.width + x) * 4;
        expect(Array.from(image.data.slice(offset, offset + 4))).toEqual(rgba);
    }
});
