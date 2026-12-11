import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI decoded RGBA16 reference pixels.
const synchronized = "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff9d659d659d659d65";

    it.each([
        [[], synchronized],
        [["-channel", "Default"], synchronized],
        [["-channel", "dEfAuLt"], synchronized],
        [["-channel", "R", "-channel", "Default"], synchronized],
        [["-channel", "R", "+channel"], synchronized],
        [["-channel", "R"], "0000177000000000dbf6bb80000a2af8ffff7fff7ffe7fff2f6c3e809470800000002af8ffffffff"],
    ] as [string[], string][])(`sync: range threshold synchronizes default channels %j`, async (channels, expected) => {
        const pixels = [61000, 6000, 0, 0, 15000, 48000, 10, 11000, 32768, 32767, 32766, 32767, 50000, 16000, 38000, 32768, 0, 11000, 65535, 65535];
        const data = Buffer.alloc(pixels.length * 2);
        pixels.forEach((value, index) => data.writeUInt16BE(value, index * 2));
        const input = Buffer.concat([Buffer.from("P7\nWIDTH 5\nHEIGHT 1\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), data]);
        const files = new Map([["/in.pam", input], ["/out", Buffer.from("KEEP")]]);

        const argv = ["/in.pam", ...channels, "-range-threshold", "10%,25%,60%,80%", "+channel", "PNG64:/out"];

        const stdout = "", stderr = "";
        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(stdout).toBe("");
        expect(stderr).toBe("");
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = decodeImage(files.get("/out")!);
        expect([output.width, output.height]).toEqual([5, 1]);
        expect(Array.from(output.data16!, value => value.toString(16).padStart(4, "0")).join("")).toBe(expected);
    });
