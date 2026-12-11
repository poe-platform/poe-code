import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it(`reports each repeated contrast position via sync`, async () => {
        const args = ["xc:gray", "-contrast", "+contrast", "null:"];

        const result = runConvertCliSync(args, new Map());
        expect(result).toMatchObject({ exitCode: 0, stderr:
            "magick: option has been replaced '-contrast', use \"-level\" at CLI arg 2\n" +
            "magick: option has been replaced '+contrast', use \"+level\" at CLI arg 3\n"
        });
    });
    it.each([
        { sign: "-", prefix: [], position: 2 },
        { sign: "+", prefix: ["-channel", "R"], position: 4 },
        { sign: "-", prefix: ["-quiet"], position: 3 },
        { sign: "+", prefix: ["-quiet"], position: 3 },
    ])(`warns for $sign contrast at $position with $prefix via sync`, async ({ sign, prefix, position }) => {
        // Native magick xc:#2060a0 xc:#c04010 xc:#5070b0 +append -strip PNG24:-.
        const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAIAAACUgoPjAAAAEklEQVQI12NQSFhwwEEgoGADABEKA6ELQwJoAAAAAElFTkSuQmCC", "base64");
        const files = new Map<string, Uint8Array>([["/input.png", input]]);

        const args = ["/input.png", ...prefix, `${sign}contrast`, "/out.png"];

        const result = runConvertCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: prefix.includes("-quiet") ? "" : `magick: option has been replaced '${sign}contrast', use "${sign}level" at CLI arg ${position}\n` });
        const output = files.get("/out.png")!;
        expect([...decodeImage(output).data]).toEqual(sign === "-"
            ? [34, 101, 169, 255, 205, 68, 17, 255, 85, 119, 188, 255]
            : [30, 91, 151, 255, 179, 60, 15, 255, 75, 105, 164, 255]);
    });
