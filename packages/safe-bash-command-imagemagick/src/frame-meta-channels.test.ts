import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: decorations pad extra planes with zero.

    it.each([
        { operations: ["-frame", "1x1"], channel: "10", expected: "000000000000ff0000000000" },
        { operations: ["-frame", "1x1"], channel: "R", expected: "bdbdbdbdbd0000bdbdbdbdbd" },
        { operations: ["-border", "1"], channel: "10", expected: "000000000000ff0000000000" },
        { operations: [], channel: "10", expected: "00ff" },
    ])(`sync: $operations channel $channel`, async ({ operations, channel, expected }) => {
        const argv = ["-size", "2x1", "xc:black", "xc:black", "xc:black", "xc:white", "gradient:black-white", "-combine",
            ...operations, "-channel", channel, "-separate", "+channel", "-depth", "8", "gray:out"];
        const files = new Map<string, Uint8Array>();

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result, stderr).toMatchObject({ exitCode: 0 });
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
