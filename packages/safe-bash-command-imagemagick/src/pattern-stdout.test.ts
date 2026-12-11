import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: unsized tiles retain their source coder;
// -size creates a PATTERN image, which has no encoder of its own.

    it.each([
        { argv: ["pattern:horizontal", "-"], hex: "50340a3820340aff000000" },
        { argv: ["pattern:horizontal", "-write", "-", "null:"], hex: "50340a3820340aff000000" },
        { argv: ["-size", "4x3", "pattern:horizontal", "-write", "-", "null:"], error: true },
        { argv: ["pattern:checkerboard", "-"], format: "gif", width: 30, height: 30 },
        { argv: ["-size", "4x3", "pattern:horizontal", "-"], error: true },
        { argv: ["-size", "4x3", "pattern:checkerboard", "-"], error: true },
        { argv: ["pattern:horizontal", "-format", "%m|%f", "info:"], text: "PBM|horizontal" },
        { argv: ["pattern:checkerboard", "-format", "%m|%f", "info:"], text: "GIF|checkerboard" },
        { argv: ["-size", "4x3", "pattern:horizontal", "-format", "%m|%f", "info:"], text: "PATTERN|horizontal" },
        { argv: ["-size", "4x3", "pattern:horizontal", "-depth", "8", "gray:-"], hex: "00000000ffffffffffffffff" },
        { argv: ["-size", "4x3", "pattern:horizontal", "png:-"], format: "png", width: 4, height: 3 },
    ])(`sync: preserves pattern source format for $argv`, async ({ argv, hex, format, width, height, text, error }) => {

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes
            : new TextEncoder().encode(typeof result.stdout === "string" ? result.stdout : "");
        expect(result.exitCode).toBe(error ? 1 : 0);
        if (error) {
            expect(result.stderr).toContain("no encode delegate for this image format 'PATTERN'");
            expect(bytes.length).toBe(0);
        } else {
            expect(result.stderr).toBe("");
            if (hex !== undefined) expect(Buffer.from(bytes).toString("hex")).toBe(hex);
            if (text !== undefined) expect(new TextDecoder().decode(bytes)).toBe(text);
            if (format !== undefined) expect(decodeImage(bytes)).toMatchObject({ format, width, height });
        }
    });
