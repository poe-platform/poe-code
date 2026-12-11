import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

    it.each(["-write", "+write"])(`preserves the image list after %s GIF in sync`, async option => {
        const files = new Map<string, Uint8Array>();

        const pixels = [255, 0, 0, 255, 0, 0, 255, 255];
        for (const [index, name] of ["r.png", "b.png"].entries()) {
            const { data } = encodeImage({ width: 1, height: 1, format: "png", space: "srgb", depth: "uchar", density: 72, channels: 4, hasAlpha: true, data: new Uint8Array(pixels.slice(index * 4, index * 4 + 4)) }, { format: "png" });
            files.set(name, data);

        }
        const args = ["r.png", "b.png", option, "mid.gif", "+append", "out.png"];

        const result = runMagickCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        const intermediate = decodeImage(files.get("mid.gif")!, { animated: true });
        expect(intermediate.pages).toBe(2);
        expect([...intermediate.data]).toEqual(pixels);
        const final = decodeImage(files.get("out.png")!);
        expect([final.width, final.height]).toEqual([2, 1]);
        expect([...final.data]).toEqual(pixels);
    });
