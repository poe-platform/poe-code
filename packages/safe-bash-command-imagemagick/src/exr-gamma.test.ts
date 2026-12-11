import { expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";
import fixtures from "./exr-fixtures.json" with { type: "json" };

// Native ImageMagick Q16-HDRI: apply gamma to .25 and .5 before PNG32 quantization.

    it(`preserves fractional EXR samples through channel gamma (sync)`, async () => {
        const bytes = new Uint8Array(Buffer.from(fixtures["none-half"], "base64"));
        const files = new Map([["/in.exr", bytes]]);

        const args = ["/in.exr", "-channel", "G", "-gamma", "2", "+channel", "PNG32:/out.png"];
        {
            const result = runConvertCliSync(args, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        }
        const output = files.get("/out.png")!;
        expect([...decodeImage(output).data]).toEqual(Array.from({ length: 18 }, () => [255, 128, 0, 255, 0, 180, 255, 255]).flat());
    });
