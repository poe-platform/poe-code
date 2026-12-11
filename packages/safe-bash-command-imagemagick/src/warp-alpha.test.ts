import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";
import fixtures from "./warp-alpha-fixtures.json" with { type: "json" };

// Native ImageMagick 7.1.2-35 Q16-HDRI: input.png <args> -depth 8|16 -strip PNG32|64:out.png.
// Covers translucent source pixels, transparent virtual pixels, opaque controls, and zero swirl.

    it.each(fixtures)(`sync: matches native $kind alpha-aware warp: $args`, async fixture => {
        const input = Buffer.from(fixture.input, "base64"), files = new Map([["/input.png", input]]);

        const args = ["/input.png", ...fixture.args, "/out.png"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result, stderr).toMatchObject({ exitCode: 0 });
        const actual = decodeImage(files.get("/out.png")!);
        const expected = decodeImage(Buffer.from(fixture.output, "base64"));
        expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
        expect(fixture.depth === 16 ? actual.data16 : actual.data).toEqual(fixture.depth === 16 ? expected.data16 : expected.data);
    });
