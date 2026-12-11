import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI recorded references.
const references = JSON.parse(readFileSync(new URL("./fixtures/raise-native.json", import.meta.url), "utf8"));

    for (const option of ["-raise", "+raise"]) {
        it.each(["2x1", "1x3"])(`preserves the interior for ${option} %s, sync`, async geometry => {
            const args = ["-size", "12x10", "xc:#406080", option, geometry, "png:-"];

            const result = runConvertCliSync(args, new Map());
            expect(result.exitCode, result.stderr).toBe(0);
            const image = decodeImage(result.stdoutBytes!);
            const offset = (geometry === "2x1" ? 1 * 12 + 2 : 3 * 12 + 1) * 4;
            expect([...image.data.slice(offset, offset + 4)]).toEqual([64, 96, 128, 255]);
        });
        it.each(["50%", "60x20%", "20x60%"])(`rejects oversized resolved bevels for ${option} %s, sync`, async geometry => {
            const args = ["-size", "12x10", "xc:#406080", option, geometry, "png:-"];

            const result = runConvertCliSync(args, new Map());
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("size must exceed bevel width");
        });
        for (const depth of [8, 16]) {
            it.each(["2x1", "1x3", "2", "2x2", "20x20%", "20x10%", "20%", "5%"])(`matches native ${option} %s at depth ${depth}, sync`, async geometry => {
    const input = readFileSync(new URL(`./fixtures/raise-input${depth}.png`, import.meta.url));
                const args = ["input.png", option, geometry, "out.png"];
                const files = new Map([["input.png", new Uint8Array(input)]]);

                const result = runConvertCliSync(args, files);
                expect(result.exitCode, result.stderr).toBe(0);
                const output = files.get("out.png")!;
    const pixels = depth === 16 ? decodeImage(output).data16! : decodeImage(output).data;
    expect(createHash("sha256").update(JSON.stringify(Array.from(pixels))).digest("hex")).toBe(references[`${option} ${geometry} ${depth}`]);
            });
        }
    }
