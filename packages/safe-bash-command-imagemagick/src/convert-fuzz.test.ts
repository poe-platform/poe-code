import { expect, it } from "vitest";
import sharp, { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each(["12xyz", "bad", "", "%", "NaN", "Infinity", "12%%", "0", "0%", "1e0%"])(`sync: validates fuzz %j before replacing a GIF`, async fuzz => {
        const base = decodeImage(await sharp({ create: { width: 1, height: 1, channels: 4, background: "gray" } }).png().toBuffer());
        const input = encodeImage({ ...base, width: 1, height: 2, pageHeight: 1, pages: 2,
            data: new Uint8Array([100, 100, 100, 255, 110, 110, 110, 255]),
            delay: [30, 50], disposal: 1 }, { format: "gif", pageHeight: 1 }).data;
        const keep = new TextEncoder().encode("keep");
        const files = new Map([["in.gif", input], ["out.gif", keep]]);

        const args = ["in.gif", "-fuzz", fuzz, "-layers", "RemoveDups", "out.gif"];

        const result = runConvertCliSync(args, files);
        const valid = ["0", "0%", "1e0%"].includes(fuzz);
        const output = files.get("out.gif")!;
        expect(result.exitCode).toBe(valid ? 0 : 1);
        if (valid) {
            expect(decodeImage(output, { animated: true }).delay).toEqual([30, 50]);
        } else {
            expect(result.stderr).toContain("invalid argument for option '-fuzz'");
            expect(output).toEqual(keep);
        }
    });
