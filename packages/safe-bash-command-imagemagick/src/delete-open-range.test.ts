import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const colors = { R: [255, 0, 0], G: [0, 255, 0], B: [0, 0, 255], W: [255, 255, 255] };

    // ImageMagick 7.1.2-35 stops deleting at a missing range endpoint.
    it.each([
        { spec: "0-", order: "RGBW" },
        { spec: "1-", order: "RGBW" },
        { spec: "2-", order: "RGBW" },
        { spec: "-2-", order: "RGBW" },
        { spec: "1-,3", order: "RGBW" },
        { spec: "3,1-", order: "RGB" },
        { spec: "1- ,3", order: "RGBW" },
        { spec: "1-,bad", order: "" },
        { spec: "0-0", order: "GBW" },
        { spec: "2-0", order: "RGBW" },
        { spec: "bad", order: "" },
    ])(`sync: -delete '$spec' matches native status and raw RGB output`, async ({ spec, order }) => {
        const args = ["xc:red", "xc:lime", "xc:blue", "xc:white", "-delete", spec, "+append", "-depth", "8", "rgb:-"];

        const files = new Map<string, Uint8Array>();
        let stdout: number[] = [];
        let exitCode: number;
        {
            const result = runMagickCliSync(args, files);
            exitCode = result.exitCode;
            expect(result.stdout).toBe("");
            stdout = [...result.stdoutBytes ?? []];
        }
        expect(exitCode).toBe(order ? 0 : 1);
        expect(stdout).toEqual([...order].flatMap(color => colors[color as keyof typeof colors]));
    });
