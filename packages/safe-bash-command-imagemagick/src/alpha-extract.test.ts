import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick PNG64 input with adjacent alpha samples 0x1234 and 0x1235.
const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABEAYAAACksqPJAAAAB3RJTUUH6gsHBzkcjsZcnAAAABRJREFUCNdjFDIJq5i1R8iEAQIYASDvArM+9YL1AAAAAElFTkSuQmCC", "base64");

    it.each([[], ["-alpha", "deactivate"], ["-alpha", "associate"], ["-alpha", "disassociate"], ["-alpha", "off"]])(`sync: extracts 16-bit alpha according to its state after %j`, async (...operators) => {
        const argv = ["in.png", ...operators, "-alpha", "extract", "out.png"];
        const files = new Map<string, Uint8Array>([["in.png", input]]);

        const stderr = "";

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(stderr).toBe("");
        const output = files.get("out.png")!;
        const opaque = operators.some(operator => operator === "off" || operator === "disassociate");
        // Native PNG output reduces the solid-white extraction to one bit.
        expect([...output.subarray(24, 26)]).toEqual([opaque ? 1 : 16, 0]);
        const image = decodeImage(output);
        expect(image.hasAlpha).toBe(false);
        expect([...(opaque ? image.data : image.data16!)]).toEqual(opaque
            ? Array(8).fill(255)
            : [0x1234, 0x1234, 0x1234, 65535, 0x1235, 0x1235, 0x1235, 65535]);
    });

// Native ImageMagick 7.1.2-35 Q16-HDRI raw RGBA output.

    it.each([
        { color: "#2060b038", operators: ["-alpha", "off"], hex: "ffffffff" },
        { color: "#2060b038", operators: ["-alpha", "deactivate"], hex: "383838ff" },
        { color: "#2060b038", operators: [], hex: "383838ff" },
        { color: "#2060b0", operators: ["-alpha", "off"], hex: "ffffffff" },
        { color: "#2060b0", operators: [], hex: "ffffffff" },
        { color: "#2060b038", operators: ["-alpha", "off", "-alpha", "activate"], hex: "000000ff" },
        { color: "#2060b038", operators: ["-alpha", "off", "-alpha", "deactivate"], hex: "ffffffff" },
        { color: "#2060b038", operators: ["-alpha", "copy", "-alpha", "deactivate"], hex: "ffffffff" },
    ])(`sync: extracts alpha from $color after $operators`, async ({ color, operators, hex }) => {
        const argv = [`xc:${color}`, ...operators, "-alpha", "extract", "-depth", "8", "rgba:out"];
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(stderr).toBe("");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });

// ImageMagick 7.1.2-35 Q16-HDRI: Disassociate disables extraction,
// while direct channel selection still reads the stored alpha sample.

    it.each([
        { operators: ["-alpha", "Disassociate", "-alpha", "extract"], hex: "ff" },
        { operators: ["-alpha", "Disassociate", "-channel", "A", "-separate", "+channel"], hex: "60" },
        { operators: ["-alpha", "Off", "-alpha", "extract"], hex: "ff" },
        { operators: ["-alpha", "On", "-alpha", "extract"], hex: "60" },
    ])(`sync: extracts or selects alpha after $operators`, async ({ operators, hex }) => {
        const argv = ["xc:#80402060", ...operators, "-depth", "8", "gray:out"];
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
