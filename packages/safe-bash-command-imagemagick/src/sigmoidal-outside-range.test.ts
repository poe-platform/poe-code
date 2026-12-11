import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixtures from "./sigmoidal-outside-range-fixtures.json" with { type: "json" };

// Native PNG32 outputs decoded independently to RGBA8; compare every sample,
// including interior values, alpha, and the moderate/centered contrast controls.
const input = Uint8Array.from(Buffer.from(fixtures.input, "base64"));

    for (const { option, geometry, rgba } of fixtures.cases) {
        it(`sync: matches the full native ramp for ${option} ${geometry}`, async () => {
            const files = new Map([["rgba.png", input]]);

            const argv = ["rgba.png", option, geometry, "PNG32:out.png"];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("out.png")!;
            const decoded = decodeImage(output);
            expect([decoded.width, decoded.height]).toEqual([16, 16]);
            expect(decoded.data).toEqual(Uint8Array.from(Buffer.from(rgba, "base64")));
        });
    }
