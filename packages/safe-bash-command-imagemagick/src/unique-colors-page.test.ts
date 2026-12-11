import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";
import cases from "./unique-colors-fixtures.json" with { type: "json" };

// Positioned 3x2 RGBA16 PNG; page results match ImageMagick 7.1.2-35 Q16-HDRI.
const fixture = cases.find(({ name }) => name === "transparent near-identical colors and repeated pixels")!;
const input = Buffer.from(fixture.input, "base64");

    it.each([
        { operations: [], width: 3, height: 2, page: { width: 9, height: 7, x: 2, y: 1 } },
        { operations: ["-unique-colors"], width: 4, height: 1, page: { width: 12, height: 4, x: 1, y: 0 } },
        { operations: ["+repage", "-unique-colors"], width: 4, height: 1, page: undefined },
        { operations: ["-unique-colors", "+repage"], width: 4, height: 1, page: undefined },
        { operations: ["-repage", "9x7-3-1", "-unique-colors"], width: 4, height: 1, page: { width: 12, height: 4, x: -2, y: -1 } },
    ])(`preserves palette placement and samples for $operations (sync)`, async ({ operations, width, height, page }) => {
        const files = new Map([["/in.png", input]]);

        const args = ["/in.png", ...operations, "PNG64:/out.png"];
        {
            const result = runMagickCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
        }
        const output = decodeImage(files.get("/out.png")!);
        expect([output.width, output.height]).toEqual([width, height]);
        expect(Array.from(output.data16!)).toEqual(operations.includes("-unique-colors") ? fixture.expected : Array.from(decodeImage(input).data16!));
        expect(output.virtualCanvas).toEqual(page);
    });
