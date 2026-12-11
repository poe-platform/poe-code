import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: 9x7 RGB fixture, PNG32 output decoded as RGBA8.
const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAkAAAAHCAIAAABV+fA3AAAAX0lEQVR4nH2LsQmAMBQFo9icO1i/8tfuEGfIDtkhO2SH7JAdMo2tRRQiiHDFwXGTc8WO/ZNF7MKLIHzHKF16Cw/JbllFG79oRxSnKGITbR6bSCKLIurrM86nZVGN/PddRtsqDADym3wAAAAASUVORK5CYII=", "base64");

    for (const [option, height, hash] of [
        ["-swirl", 7, "98526fccb36f4ac3c0046a411402c4e1316fe4e334812d0d14eb4349220127fe"],
        ["-implode", 7, "37d987ca37e896fff35d9207b9c0284cdf728b34e8c9953c1863a337d5f047b0"],
        ["-wave", 8, "c622d83ca1056ee040416e7d255c91dba4806ee94d5157b6a8a63999e0e13c09"]
    ] as const) {
        it.each(["3:4", "0.75", "%[option:ratio]"])(`sync: ${option} %s matches native ratio pixels`, async geometry => {
            const original = new TextEncoder().encode("KEEP");
            const files = new Map([["/in.png", input], ["/out.png", original]]);

            const argv = ["/in.png", "-set", "option:ratio", "3:4", option, geometry, "PNG32:/out.png"];

            const result = runConvertCliSync(argv, files);
            expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
            const output = decodeImage(files.get("/out.png")!);
            expect([output.width, output.height]).toEqual([9, height]);
            expect(createHash("sha256").update(output.data).digest("hex")).toBe(hash);
        });
    }
