import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";

const input = readFileSync(new URL("./fixtures/rotate-intermediate-input.png", import.meta.url));
// ImageMagick 7.1.2-35 Q16-HDRI: input.png -rotate 30 +repage -rotate -30 PNG32:out.png.
const native = decodeImage(readFileSync(new URL("./fixtures/rotate-intermediate-native.png", import.meta.url)));

    it(`sync: retains intermediate precision between rotations of 8-bit input`, async () => {

        const files = new Map([["/input.png", input]]);

        const args = ["/input.png", "-rotate", "30", "+repage", "-rotate", "-30", "PNG32:/out.png"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result, stderr).toMatchObject({ exitCode: 0 });
        const actual = decodeImage(files.get("/out.png")!);
        expect([actual.width, actual.height]).toEqual([18, 17]);
        expect(actual.virtualCanvas).toMatchObject({ x: -3, y: -3 });
        expect(actual.data).toEqual(native.data);
    });
