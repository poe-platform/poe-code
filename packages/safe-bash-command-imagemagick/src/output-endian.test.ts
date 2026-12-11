import { readFileSync } from "node:fs";
import { decodeImage } from "@poe-code/image-ast";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = readFileSync(new URL("./fixtures/raw-rgb16.png", import.meta.url));
// ImageMagick 7.1.2-35 Q16-HDRI raw output bytes.
const expected = {
    "rgb": {
        "MSB": "1234456789abcdef13792468",
        "LSB": "34126745ab89efcd79136824",
        "Undefined": "1234456789abcdef13792468"
    },
    "rgba": {
        "MSB": "1234456789abffffcdef13792468ffff",
        "LSB": "34126745ab89ffffefcd79136824ffff",
        "Undefined": "1234456789abffffcdef13792468ffff"
    },
    "bgr": {
        "MSB": "89ab4567123424681379cdef",
        "LSB": "ab896745341268247913efcd",
        "Undefined": "89ab4567123424681379cdef"
    },
    "bgra": {
        "MSB": "89ab45671234ffff24681379cdefffff",
        "LSB": "ab8967453412ffff68247913efcdffff",
        "Undefined": "89ab45671234ffff24681379cdefffff"
    },
    "gray": {
        "MSB": "3f713c59",
        "LSB": "713f593c",
        "Undefined": "3f713c59"
    },
    "graya": {
        "MSB": "3f71ffff3c59ffff",
        "LSB": "713fffff593cffff",
        "Undefined": "3f71ffff3c59ffff"
    },
    "ppm": {
        "MSB": "50360a3220310a36353533350a1234456789abcdef13792468",
        "LSB": "50360a3220310a36353533350a1234456789abcdef13792468",
        "Undefined": "50360a3220310a36353533350a1234456789abcdef13792468"
    }
};

    for (const coder of ["rgb", "rgba", "bgr", "bgra", "gray", "graya", "ppm", "png"]) {
        for (const endian of ["MSB", "LSB", "Undefined"]) {
            it(`sync: ${coder} ${endian} matches native bytes`, async () => {
                const options = ["-depth", "16", "-endian", endian];
                const files = new Map([["in.png", new Uint8Array(input)]]);

                const args = ["in.png", ...options, "-write", `${coder}:out.bin`, `${coder}:-`];
                const result = runConvertCliSync(args, files);
                expect(result.exitCode, result.stderr).toBe(0);
                const written = files.get("out.bin")!;
                for (const bytes of [written, result.stdoutBytes!]) {
                    if (coder === "png") {
                        expect(Array.from(decodeImage(bytes).data16!)).toEqual([0x1234, 0x4567, 0x89ab, 65535, 0xcdef, 0x1379, 0x2468, 65535]);
                    } else expect(Buffer.from(bytes).toString("hex")).toBe(expected[coder as keyof typeof expected][endian as "MSB" | "LSB" | "Undefined"]);
                }
            });
        }
    }
