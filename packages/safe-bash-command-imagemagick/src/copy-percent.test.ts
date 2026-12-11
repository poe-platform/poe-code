import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Exact RGBA8 output from ImageMagick 7.1.2-35 Q16-HDRI.
const input = Buffer.concat([Buffer.from("P6\n4 2\n255\n"), Buffer.from(Array.from({ length: 24 }, (_, i) => i * 10))]);
const cases = [
    [["-set", "option:src", "2x1", "-set", "option:dst", "+2+1"], "50x50%", "+2+1", "000a14ff1e2832ff3c4650ff5a646eff78828cff96a0aaff000a14ff1e2832ff"],
    [[], "50%", "+2+1", "000a14ff1e2832ff3c4650ff5a646eff78828cff96a0aaff000a14ff1e2832ff"],
    [[], "25x100%", "+1+0", "000a14ff000a14ff3c4650ff5a646eff78828cff78828cffb4bec8ffd2dce6ff"],
    [[], "2x1+0+0", "+2+1", "000a14ff1e2832ff3c4650ff5a646eff78828cff96a0aaff000a14ff1e2832ff"],
    [[], "2x1", "+2+1", "000a14ff1e2832ff3c4650ff5a646eff78828cff96a0aaff000a14ff1e2832ff"],
] as const;

    it.each(cases)(`resolves copy dimensions against the image (sync): %j %s %s`, async (settings, geometry, offset, expected) => {
        const files = new Map([["in.ppm", input], ["out", Buffer.from("KEEP")]]);

        const args = [...settings, "in.ppm", "-copy", geometry, offset, "PNG32:out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("out")!;
        const image = decodeImage(bytes);
        expect([image.width, image.height]).toEqual([4, 2]);
        expect(Buffer.from(image.data).toString("hex")).toBe(expected);
    });
