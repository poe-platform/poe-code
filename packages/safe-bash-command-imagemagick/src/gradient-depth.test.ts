import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

    it.each([
        { size: "1x5", input: "gradient:black-white", samples: [0, 0x4000, 0x8000, 0xbfff, 0xffff] },
        { size: "5x1", input: "gradient:black-white", samples: [0, 0x4000, 0x8000, 0xbfff, 0xffff] },
        { size: "1x4", input: "gradient:black-white", samples: [0, 0x5555, 0xaaaa, 0xffff] },
        { size: "1x1", input: "gradient:black-white", samples: [0] },
        { size: "5x1", input: "radial-gradient:black-white", samples: [0xffff, 0x8000, 0, 0x8000, 0xffff] }
    ])(`sync: preserves PNG64 gradient samples for $size $input`, async ({ size, input, samples }) => {
        const argv = ["-size", size, input, "PNG64:out.png"];
        const files = new Map<string, Uint8Array>();

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(stderr).toBe("");
        const image = decodeImage(files.get("out.png")!);
        expect(image.data16 && [...image.data16]).toEqual(samples.flatMap(value => [value, value, value, 0xffff]));
    });
