import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Exact RGBA8 output from ImageMagick 7.1.2-35 Q16-HDRI.
const input = Buffer.concat([Buffer.from("P6\n4 2\n255\n"), Buffer.from(Array.from({ length: 24 }, (_, i) => i * 10))]);
const cases = [
    ["1x1+3+1", "+1.75+0", "000a14ffd2dce6ff3c4650ff5a646eff78828cff96a0aaffb4bec8ffd2dce6ff"],
    ["1x1+3+1", "+0.25+1.5", "000a14ff1e2832ff3c4650ff5a646effd2dce6ff96a0aaffb4bec8ffd2dce6ff"],
    ["1x1+1.5+0", "+3+1", "000a14ff1e2832ff3c4650ff5a646eff78828cff96a0aaffb4bec8ff1e2832ff"],
    ["1x1+3+1", "+1+0", "000a14ffd2dce6ff3c4650ff5a646eff78828cff96a0aaffb4bec8ffd2dce6ff"],
    ["1x1+1+0", "+3+1", "000a14ff1e2832ff3c4650ff5a646eff78828cff96a0aaffb4bec8ff1e2832ff"],
] as const;

    it.each(cases)(`copies whole pixels for offsets (sync): %s %s`, async (geometry, offset, expected) => {
        const files = new Map([["in.ppm", input], ["out", Buffer.from("KEEP")]]);

        const args = ["in.ppm", "-copy", geometry, offset, "PNG32:out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("out")!;
        const image = decodeImage(bytes);
        expect([image.width, image.height]).toEqual([4, 2]);
        expect(Buffer.from(image.data).toString("hex")).toBe(expected);
    });
