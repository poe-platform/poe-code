import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

const colors: Record<string, number[]> = { ".": [255, 255, 255, 255], R: [255, 0, 0, 255], B: [0, 0, 255, 255] };

// ImageMagick 7.1.2-35 Q16-HDRI: dimensions and decoded PNG32 RGBA8 pixels.

    it.each([
        { operation: "+smush", method: undefined, before: false, rows: [".....", "...R.", ".....", "....B"] },
        { operation: "-smush", method: undefined, before: false, rows: ["....", "...R", ".B.."] },
        { operation: "+smush", method: "Transparent", before: false, rows: ["....", "...R", "....", "...B"] },
        { operation: "+smush", method: "Transparent", before: true, rows: ["....", "...R", "....", "...B"] },
        { operation: "-smush", method: "Black", before: false, rows: ["....", "...R", "....", "....", "....", ".B.."] },
        { operation: "-smush", method: "Black", before: true, rows: ["....", "...R", "....", "....", "....", ".B.."] },
    ])(`sync $operation uses the shorter input's $method virtual pixels (before input: $before)`, async ({ operation, method, before, rows }) => {
        const setting = method ? ["-virtual-pixel", method] : [];
        const left = operation === "+smush" ? setting : [], right = operation === "-smush" ? setting : [];
        const argv = ["-respect-parentheses",
            "(", ...(before ? left : []), "-size", "4x2", "xc:none", "-fill", "red", "-draw", "point 3,1", ...(!before ? left : []), ")",
            "(", ...(before ? right : []), "-size", "2x4", "xc:none", "-fill", "blue", "-draw", "point 1,3", ...(!before ? right : []), ")",
            operation, "0", "PNG32:/out.png"];

        const files = new Map<string, Uint8Array>();

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const actual = decodeImage(files.get("/out.png")!);
        expect([actual.width, actual.height]).toEqual([rows[0]!.length, rows.length]);
        expect([...actual.data]).toEqual(rows.flatMap(row => [...row].flatMap(pixel => colors[pixel]!)));
    });
