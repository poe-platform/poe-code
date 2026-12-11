import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native Q16-HDRI preserves the exact reference color in all eight source pixels.
const input = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAABCAIAAABsYngUAAAAIklEQVR4nGP4z8DwQYOV4T8D1wkRBob/croLvL29t2zZAgBmEgjpoGIlEgAAAABJRU5ErkJggg==", "base64"));
const palette16 = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABEAIAAADA54+dAAAAD0lEQVR4nGMQMgmrmLUHAAYnAmsO3tV6AAAAAElFTkSuQmCC", "base64"));
const palette8 = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC", "base64"));

    it.each([[["+dither"]], [["-dither", "FloydSteinberg"]], [["-dither", "Riemersma"]]])(`sync: retains reference palette precision with %j`, async (options) => {
        for (const [palette, color] of [[palette16, [0x1234, 0x5678, 0x9abc, 65535]], [palette8, [0, 0, 65535, 65535]]] as const) {
            const files = new Map([["in.png", input], ["palette.png", palette]]);

            const argv = ["in.png", ...options, "-remap", "palette.png", "PNG64:out.png"];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("out.png")!;
            const decoded = decodeImage(output);
            expect(Array.from(decoded.data16!)).toEqual(Array.from({ length: 8 }, () => [...color]).flat());
        }
    });
