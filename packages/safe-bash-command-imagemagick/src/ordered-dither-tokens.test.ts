import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";
import fixtures from "./ordered-dither-token-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: in8.png -ordered-dither ARG PNG32:out.png.
// Hashes cover all decoded RGBA8 pixels, including alpha and tiled map positions.

    it.each(fixtures.cases)(`sync: matches native ordered-dither token parsing for %j`, async (argument, expected) => {
        const input = Buffer.from(fixtures.input, "base64");
        const files = new Map<string, Uint8Array>([["in.png", input]]);

        const argv = ["in.png", "-ordered-dither", argument!, "PNG32:out.png"];

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        const output = decodeImage(files.get("out.png")!);
        expect(createHash("sha256").update(output.data).digest("hex")).toBe(expected);
    });
