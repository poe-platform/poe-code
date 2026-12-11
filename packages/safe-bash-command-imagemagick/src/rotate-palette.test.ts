import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixtures from "./rotate-palette-fixtures.json" with { type: "json" };

// Native Q16-HDRI: input -rotate angle -channel R -solarize 40% PNG32:output.png.
// Indexed and direct inputs contain identical pixels; only storage class differs.

    it.each(fixtures.cases)(`sync: rotates $input by $angle with native storage and solarize behavior`, async fixture => {
        const input = Buffer.from(fixtures.inputs[fixture.input as keyof typeof fixtures.inputs], "base64");
        const files = new Map<string, Uint8Array>([["/in.png", input]]);

        const args = ["/in.png", "-rotate", fixture.angle, "-write", "PNG32:/before.png", "-channel", "R", "-solarize", "40%", "-write", "PNG32:/after.png", "-format", "%r|%wx%h|%g", "info:"];
        let stdout = "", stderr = "";
        const result = runConvertCliSync(args, files);
        if (typeof result.stdout === "string") stdout = result.stdout;
        if (typeof result.stderr === "string") stderr = result.stderr;
        expect(result.exitCode, stderr).toBe(0);
        for (const stage of ["before", "after"] as const) {
            const bytes = files.get(`/${stage}.png`)!;
            const image = decodeImage(bytes);
            expect([image.width, image.height]).toEqual(fixture.dimensions);
            expect(Buffer.from(image.data).toString("base64"), stage).toBe(fixture[stage]);
        }
        const [storage, dimensions, page] = stdout.trimEnd().split("|");
        expect(storage).toContain(fixture.storage);
        expect(dimensions).toBe(fixture.dimensions.join("x"));
        expect(page).toBe(fixture.page);
    });
