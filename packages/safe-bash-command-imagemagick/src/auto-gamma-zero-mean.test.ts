import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: complete big-endian 16-bit RGBA output.
const cases = [
    { name: "zero green mean", input: "red", channels: ["-channel", "G"], expected: "ffffffff0000ffff" },
    { name: "black", input: "black", channels: [], expected: "ffffffffffffffff" },
    { name: "transparent black", input: "#00000000", channels: [], expected: "ffffffffffffffff" },
    { name: "full red mean", input: "red", channels: ["-channel", "R"], expected: "ffff00000000ffff" },
    { name: "one quantum mean", input: "#000100010001", channels: [], expected: "800080008000ffff" },
    { name: "white", input: "white", channels: [], expected: "ffffffffffffffff" },
];

    it.each(cases)(`sync: auto-gamma matches native $name`, async ({ input, channels, expected }) => {
        const argv = [`xc:${input}`, ...channels, "-auto-gamma", ...(channels.length ? ["+channel"] : []),
            "-depth", "16", "-endian", "MSB", "rgba:/out"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });
