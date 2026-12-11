import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

const input = readFileSync(new URL("./fixtures/rotate-background.png", import.meta.url));
// ImageMagick 7.1.2-35 Q16-HDRI: magick input.png -rotate 30 PNG32:output.png.
const native = decodeImage(readFileSync(new URL("./fixtures/rotate-background-native.png", import.meta.url)));

    it.each([undefined, "#22dd44", "white"])(`rotates with stored PNG background or explicit %s (sync)`, async background => {
        expect(decodeImage(input).backgroundColor).toEqual({ r: 34, g: 221, b: 68, a: 255 });
        const files = new Map([["input.png", input]]);

        const args = ["input.png", ...(background ? ["-background", background] : []), "-rotate", "30", "PNG32:out.png"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const output = decodeImage(files.get("out.png")!);
        expect([output.width, output.height]).toEqual([9, 9]);
        expect([...output.data.slice(0, 4)]).toEqual(background === "white" ? [255, 255, 255, 255] : [34, 221, 68, 255]);
        if (background !== "white") expect(output.data).toEqual(native.data);
    });
