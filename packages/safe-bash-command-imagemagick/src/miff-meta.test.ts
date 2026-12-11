import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const count of [5, 6]) for (const depth of [8, 16]) {
        it(`sync: writes ${count} MIFF channels at depth ${depth}`, async () => {
            const planes = Array.from({ length: count }, (_, channel) => Uint8Array.from({ length: 8 * depth / 8 }, (_, byte) => {
                const pixel = Math.floor(byte / (depth / 8));
                return depth === 16 && byte % 2 ? (channel * 7 + pixel * 3 + 1) % 256 : (41 * channel + 13 * pixel + 5) % 256;
            }));
            const files = new Map(planes.map((plane, index) => [`p${index}.pgm`, Buffer.concat([Buffer.from(`P5\n4 2\n${depth === 8 ? 255 : 65535}\n`), plane])]));

            const args = [...files.keys(), "-combine", "out.miff"];
            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            const bytes = files.get("out.miff")!;
            const end = bytes.indexOf(26);
            const expected = Uint8Array.from(Array.from({ length: 8 }, (_, pixel) => planes.flatMap(plane => [...plane.subarray(pixel * depth / 8, (pixel + 1) * depth / 8)])).flat());
            expect(Buffer.from(bytes.subarray(end + 1)).toString("hex")).toBe(Buffer.from(expected).toString("hex"));
            expect(new TextDecoder().decode(bytes.subarray(0, end))).toContain(`number-channels=${count} number-meta-channels=${count - 4}`);

        });
    }
