import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, followed by +channel -depth 8 cmyk:-.
const cases = [
    { operations: ["-normalize"], expected: "ff0086fffffa005e0f009e41" },
    { operations: ["-channel", "Black", "-normalize"], expected: "d50055ffd595002414006200" },
    { operations: [], expected: "d500559fd595003f1400622f" },
    { operations: ["-contrast-stretch", "2%x1%"], expected: "ff0086fffffa005e0f009e41" },
    { operations: ["-equalize"], expected: "ff00aaffffaa00aa5500aa55" },
];

    it.each(cases)(`sync: normalizes selected CMYK inks for $operations`, async ({ operations, expected }) => {
        const files = new Map<string, Uint8Array>();

        const argv = ["xc:#106040", "xc:#2050c0", "xc:#c0d080", "+append", "-colorspace", "CMYK",
            ...operations, "+channel", "-depth", "8", "cmyk:-"];

        const chunks: Uint8Array[] = [];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
