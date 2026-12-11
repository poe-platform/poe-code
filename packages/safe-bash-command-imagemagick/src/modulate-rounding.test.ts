import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixtures from "./modulate-rounding-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: rgba.png -modulate VALUE PNG32:out.png,
// then out.png -depth 8 rgba:-. The 16x16 ramp includes RGB half-step samples.

    it.each(fixtures.samples)(`matches native HSL byte rounding for $value via sync`, async ({ value, rgba }) => {
        const input = Uint8Array.from(Buffer.from(fixtures.input, "base64"));
        const files = new Map([["/in.png", input]]);

        const argv = ["/in.png", "-modulate", value, "PNG32:/out.png"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = decodeImage(files.get("/out.png")!);
        expect(output.width).toBe(16);
        expect(output.height).toBe(16);
        expect(output.data).toEqual(Uint8Array.from(Buffer.from(rgba, "base64")));
    });
