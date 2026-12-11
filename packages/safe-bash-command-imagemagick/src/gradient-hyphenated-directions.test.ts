import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7 Q16-HDRI reference bytes, 5x3 grayscale in row order.
const directions = [
    { names: ["NorthEast", "North-East", "nOrTh-eAsT"], expected: "ff800080ffffb480b4ffffffffffff" },
    { names: ["SouthWest", "South-West", "sOuTh-wEsT"], expected: "80b4ffffff0080ffffff80b4ffffff" },
    { names: ["NorthWest", "North-West", "nOrTh-wEsT"], expected: "0080ffffff80b4ffffffffffffffff" },
    { names: ["SouthEast", "South-East", "sOuTh-eAsT"], expected: "ffb480b4ffff800080ffffb480b4ff" },
];

    for (const { names, expected } of directions) {
        it.each(names)(`sync: radial gradient direction %s`, async (direction) => {
            const argv = ["-size", "5x3", "-define", `gradient:direction=${direction}`, "radial-gradient:black-white", "-depth", "8", "gray:-"];

            const files = new Map<string, Uint8Array>();
            let bytes: Buffer;
            {
                const result = runMagickCliSync(argv, files);
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
                bytes = Buffer.from(result.stdoutBytes ?? result.stdout);
            }
            expect(bytes.toString("hex")).toBe(expected);
        });
    }
