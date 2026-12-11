import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";
import fixtures from "./extent-compose-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI; PNG32/PNG64 outputs decoded independently to RGBA, LSB.

    it.each(fixtures.cases)(`sync: $depth-bit $compose onto $background, $gravity $geometry`, async ({ depth, args, width, height, rgba }) => {
        const input = Buffer.from(depth === 16 ? fixtures.input16 : fixtures.input, "base64");
        const files = new Map([["/in.png", input]]);

        const argv = ["/in.png", ...args, `${depth === 16 ? "PNG64" : "PNG32"}:/out.png`];

        const result = runMagickCliSync(argv, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr })
            .toEqual({ exitCode: 0, stderr: "" });
        const output = decodeImage(files.get("/out.png")!);
        expect([output.width, output.height]).toEqual([width, height]);
        const expected = Buffer.from(rgba, "base64");
        if (depth === 16) {
            expect(output.data16).toBeDefined();
            expect(Array.from(output.data16!)).toEqual(Array.from({ length: expected.length / 2 }, (_, i) => expected.readUInt16LE(i * 2)));
        } else expect(output.data).toEqual(new Uint8Array(expected));
    });
