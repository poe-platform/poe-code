import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

// Native: magick -size 2x1 'xc:#123456789abc' -strip PNG48:-
const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABEAIAAAAr0DSeAAAAFUlEQVQI12MUMgmrmLWHgYGBgYEBABS2Amwu+cPfAAAAAElFTkSuQmCC", "base64");

    it.each(["+append", "-append"])(`sync: preserves exact opaque RGB16 samples with %s`, async direction => {
        const argv = ["in.png", "in.png", direction, "out.png"];
        const files = new Map<string, Uint8Array>([["in.png", input]]);

        const stderr = "";

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(stderr).toBe("");
        const output = files.get("out.png")!;
        const image = decodeImage(output);
        expect([image.width, image.height]).toEqual(direction === "+append" ? [4, 1] : [2, 2]);
        expect(image.data16 && [...image.data16]).toEqual(Array.from({ length: 4 }, () => [0x1234, 0x5678, 0x9abc, 0xffff]).flat());
    });
