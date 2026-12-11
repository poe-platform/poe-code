import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixtures from "./modulate-intermediate-fixtures.json" with { type: "json" };

it("retains the linear RGB label after neutral modulation", () => {
    const files = new Map([["/in.png", Buffer.from(fixtures.input, "base64")]]);
    const result = runConvertCliSync(["/in.png", "-colorspace", "RGB", "-modulate", "100", "-format", "%[colorspace]", "info:"], files);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("RGB");
});

// ImageMagick 7.1.2-31 Q16-HDRI: input PNG -> options -> PNG32 -> depth-8 RGBA.

    it.each(fixtures.cases)(`preserves converted modulation samples via sync: $options`, async ({ options, rgba }) => {
        const input = Buffer.from(fixtures.input, "base64");

        const files = new Map([["/in.png", input]]);

        const argv = ["/in.png", ...options, "PNG32:/out.png"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out.png")!;
        expect([...decodeImage(output).data]).toEqual([...Buffer.from(rgba, "base64")]);
    });
