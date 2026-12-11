import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick PNG output for the same RGBA input and explicit RGB channels.

    it.each([
        { operator: "+level", gamma: "1.2", expected: [84, 120, 159, 160] },
        { operator: "+level", gamma: "0.5", expected: [137, 162, 184, 160] },
        { operator: "+level", gamma: "1", expected: [96, 131, 166, 160] },
        { operator: "-level", gamma: "1.2", expected: [123, 189, 250, 160] },
    ])(`matches native $operator gamma $gamma via sync`, async ({ operator, gamma, expected }) => {
        const input = await sharp(Uint8Array.from([100, 150, 200, 160]), {
            raw: { width: 1, height: 1, channels: 4 }
        }).png().toBuffer();
        const files = new Map([["/input.png", input]]);

        const args = ["/input.png", "-channel", "RGB", operator, `10%,80%,${gamma}`, "/out.png"];
        const result = runConvertCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0 });
        const output = files.get("/out.png")!;
        expect([...decodeImage(output).data]).toEqual(expected);
    });
