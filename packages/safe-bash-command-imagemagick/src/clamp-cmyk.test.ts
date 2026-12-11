import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    // ImageMagick 7.1.2-35 Q16-HDRI, complete cyan/magenta/yellow/black/alpha bytes.
    it.each([
        { channel: "K", clamp: true, expected: "4b550040c0" },
        { channel: "C", clamp: true, expected: "4055009cc0" },
        { channel: "CMYK", clamp: true, expected: "40400040c0" },
        { channel: "K", clamp: false, expected: "4b55009cc0" },
        { channel: "A", clamp: true, expected: "4b55009c40" },
        { channel: "CMYKA", clamp: true, expected: "4040004040" },
        { channel: "", clamp: true, expected: "4040004040" },
        { channel: "CMYK", clamp: true, before: ["subtract", "65535"], after: ["add", "16384"], expected: "40404040c0" },
    ])(`sync: clamps selected $channel samples before division (clamp=$clamp)`, async ({ channel, clamp, expected, before = ["multiply", "4"], after = ["divide", "4"] }) => {

        const files = new Map<string, Uint8Array>();
        const args = ["xc:#464263c0", "-colorspace", "CMYK", ...(channel ? ["-channel", channel] : []),
            "-evaluate", ...before, ...(clamp ? ["-clamp"] : []),
            "-evaluate", ...after, "+channel", "-depth", "8", "cmyka:/out"];
        const stderr = "";
        const result = runMagickCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
