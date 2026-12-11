import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI; output samples are C, M, Y, K, A.

    it.each([
        [[], "ff0000000000ffffffff00000000ff"],
        [["-channel", "K"], "c6390000400080bfffa0004d0000ee"],
        [["-channel", "R"], "ff39006f400080bf7fa0004d005fee"],
        [["-channel", "A"], "c639006f000080bf7fff004d005fff"],
        [null, "c639006f400080bf7fa0004d005fee"],
    ] as const)(`sync: thresholds CMYK ink samples with %j`, async (options, expected) => {
        const sentinel = new TextEncoder().encode("KEEP");
        const files = new Map([["out", sentinel]]);

        const argv = ["xc:#20709040", "xc:#804020a0", "xc:#a070a0ee", "+append", "-colorspace", "CMYK",
            ...(options === null ? [] : [...options, "-lat", "3x1", "+channel"]), "-depth", "8", "cmyka:out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });

    it.each(["cmyka", "rgba"])(`sync: preserves Q16 channels and updates the %s backing when thresholding black`, async format => {
        const samples = [32768, 32767, 32768].flatMap((black, i) => [0, 65535, 32768, black, 12345 + i]);
        const input = new Uint8Array(samples.length * 2);
        samples.forEach((value, i) => new DataView(input.buffer).setUint16(i * 2, value));
        const files = new Map([["input", input]]);

        const argv = ["-size", "3x1", "-depth", "16", "-endian", "MSB", "cmyka:input",
            "-channel", "K", "-lat", "3x1", "+channel", ...(format === "rgba" ? ["-colorspace", "sRGB"] : []), `${format}:out`];
        const result = runConvertCliSync(argv, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const output = files.get("out")!;
        const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
        expect(Array.from({ length: output.length / 2 }, (_, i) => view.getUint16(i * 2))).toEqual(
            [65535, 0, 65535].flatMap((black, i) => format === "cmyka" ? [0, 65535, 32768, black, 12345 + i]
                : [65535 - black, 0, black ? 0 : 32767, 12345 + i]),
        );
    });
