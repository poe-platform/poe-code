import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

const rgb = [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0];
const masked = ["-write-mask", "/mask.png"];
// Native ImageMagick 7.1.2: alpha opaque selects mask values above half;
// alpha transparent initializes RGB-only input without masking; negate uses ordinary protection.

    it.each([
        { name: "transparent", mask: [255, 0, 0, 0], operations: [...masked, "-alpha", "transparent", "+write-mask"], alpha: [0, 0, 0, 0] },
        { name: "opaque", mask: [255, 0, 0, 0], operations: ["-alpha", "transparent", ...masked, "-alpha", "opaque", "+write-mask"], alpha: [255, 0, 0, 0] },
        { name: "opaque gray mask", mask: [0, 64, 127, 191], operations: ["-alpha", "transparent", ...masked, "-alpha", "opaque", "+write-mask"], alpha: [0, 0, 0, 255] },
        { name: "plain transparent", mask: [255, 0, 0, 0], operations: ["-alpha", "transparent"], alpha: [0, 0, 0, 0] },
        { name: "negate", mask: [255, 0, 0, 0], operations: [...masked, "-negate", "+write-mask"], alpha: [255, 255, 255, 255] },
        { name: "cleared mask", mask: [255, 0, 0, 0], operations: [...masked, "+write-mask", "-negate"], alpha: [255, 255, 255, 255] },
    ])(`sync: $name preserves all RGBA tuples`, async ({ name, mask, operations, alpha }) => {
        const input = await sharp(Uint8Array.from(rgb), { raw: { width: 4, height: 1, channels: 3 } }).png().toBuffer();
        const maskBytes = await sharp(Uint8Array.from(mask.flatMap(value => [value, value, value])), { raw: { width: 4, height: 1, channels: 3 } }).png().toBuffer();
        const files = new Map([["/input.png", input], ["/mask.png", maskBytes]]);

        const argv = ["/input.png", ...operations, "PNG32:/out.png"];

        const stderr = "";
        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        const output = files.get("/out.png")!;
        expect([...decodeImage(output).data]).toEqual(alpha.flatMap((a, pixel) => [
            ...rgb.slice(pixel * 3, pixel * 3 + 3).map(value => name === "cleared mask" || name === "negate" && pixel > 0 ? 255 - value : value), a,
        ]));
    });
