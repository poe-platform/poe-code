import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";
import fixtures from "./rotate-alpha-off-fixtures.json" with { type: "json" };

// Native ImageMagick Q16-HDRI: raw RGBA8 and formatted pixels from the same rotation.

    it.each(fixtures)(`preserves background alpha after rotation $options (sync)`, async ({ options, hex, info }) => {
        const files = new Map<string, Uint8Array>();

        const args = [...options, "-write", "rgba:/pixels", "-format", "%[channels]|%[hex:p{0,0}]|%[hex:p{3,2}]", "info:/info"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const pixels = files.get("/pixels")!;
        const text = files.get("/info")!;
        expect(Buffer.from(pixels).toString("hex")).toBe(hex);
        expect(Buffer.from(text).toString()).toBe(info);
    });
