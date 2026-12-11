import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

import fixtures from "./ordered-dither-hue-fixtures.json" with { type: "json" };

// Native ImageMagick 7.1.2-31 Q16-HDRI, decoded PNG32 RGBA8.
const input = Buffer.from(fixtures.input, "base64");

    it.each(fixtures.cases)(`sync: matches native hue-space ordered dither $args`, async ({ args: options, first, hash }) => {
        const argv = ["in.png", ...options, "PNG32:out.png"];
        const files = new Map<string, Uint8Array>([["in.png", input]]);

        const stderr = "";
        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        const output = decodeImage(files.get("out.png")!);
        expect([output.width, output.height]).toEqual([8, 8]);
        expect([...output.data.slice(0, 4)]).toEqual(first);
        expect(createHash("sha256").update(output.data).digest("hex")).toBe(hash);
    });
