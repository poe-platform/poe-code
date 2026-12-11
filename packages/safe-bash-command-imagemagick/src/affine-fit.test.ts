import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync, runIdentifyCliSync } from "./index.js";
import fixtures from "./affine-fit-fixtures.json" with { type: "json" };

// Decoded RGBA bytes recorded with ImageMagick 7.1.2-35 Q16-HDRI.

    it.each(fixtures.cases)(`matches native Affine $name (sync)`, async reference => {
        const input = Buffer.from(fixtures.input, "base64");
        const keep = new TextEncoder().encode("KEEP");

        const files = new Map([["/input.png", input], ["/out.png", keep]]);
        const args = ["/input.png", ...reference.options, reference.operator, "Affine", reference.points, "/out.png"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const bytes = files.get("/out.png")!;
        const output = decodeImage(bytes);
        expect([output.width, output.height]).toEqual([reference.width, reference.height]);
        expect(runIdentifyCliSync(["-format", "%g", "/out.png"], new Map([["/out.png", bytes]])).stdout).toBe(reference.page);
        expect(output.data).toEqual(new Uint8Array(Buffer.from(reference.rgba, "base64")));
    });
