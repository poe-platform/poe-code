import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, raw big-endian 16-bit RGBA.
const cases = [
    { name: "CMYK fill tint", args: ["xc:#4278a280", "-fill", "cmyk(11%,22%,33%,44%)", "-tint", "30"], expected: "208f552089978080" },
    { name: "CMYK fill colorize", args: ["xc:#4278a280", "-fill", "cmyk(11%,22%,33%,44%)", "-colorize", "100"], expected: "1c293852547b8080" },
    { name: "standalone CMYK color", args: ["xc:cmyk(11%,22%,33%,44%)"], expected: "7f976fd2600dffff" },
    { name: "RGB fill tint", args: ["xc:#4278a280", "-fill", "#d65541", "-tint", "30"], expected: "1e3722f14d838080" },
    { name: "RGB fill colorize", args: ["xc:#4278a280", "-fill", "#d65541", "-colorize", "100"], expected: "d6d6555541418080" },
];

    it.each(cases)(`sync: $name`, async ({ args, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = [...args, "-depth", "16", "-endian", "MSB", `rgba:${"/out"}`];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
