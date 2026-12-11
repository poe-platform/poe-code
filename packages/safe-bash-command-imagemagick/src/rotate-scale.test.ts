import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import references from "./fixtures/rotate-scale.json" with { type: "json" };

// Native ImageMagick 7.1.2-31 Q16-HDRI, PNG32 output decoded to 8-bit RGBA.

    it.each(references.cases)(`matches native rotation scale: $name (sync)`, async ({ options, angle, geometry, rgba }) => {
        const input = Buffer.from(references.input, "base64");
        const files = new Map([["/input.png", input]]);

        const args = ["/input.png", ...options, "-rotate", angle, "PNG32:/out.png"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const output = decodeImage(files.get("/out.png")!);
        const page = output.virtualCanvas ?? { width: output.width, height: output.height, x: 0, y: 0 };
        expect([output.width, output.height, page.width, page.height, page.x, page.y]).toEqual(geometry);
        expect(output.data).toEqual(new Uint8Array(Buffer.from(rgba, "base64")));
    });
