import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI distinguishes empty and omitted stops.

    it.each([
        { background: "white", stops: "red-", expected: "ff0000ffffffffff" },
        { background: "lime", stops: "red-", expected: "ff0000ffffffffff" },
        { background: "white", stops: "red", expected: "ff0000ff000000ff" },
        { background: "lime", stops: "red-white", expected: "ff0000ffffffffff" },
    ])(`sync: gradient:$stops with $background background`, async ({ background, stops, expected }) => {
        const argv = ["-size", "2x1", "-background", background, `gradient:${stops}`, "-depth", "8", "rgba:-"];

        const files = new Map<string, Uint8Array>();

        let bytes: Buffer;
        {
            const result = runMagickCliSync(argv, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            bytes = Buffer.from(result.stdoutBytes ?? result.stdout);
        }
        expect(bytes.toString("hex")).toBe(expected);
    });
