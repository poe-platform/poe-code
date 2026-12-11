import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";
import fixtures from "./exr-fixtures.json" with { type: "json" };

// Native ImageMagick exposes opaque alpha even when an EXR has only B, G, R planes.

    for (const input of ["none-half", "alpha", "png"] as const) {
        for (const alpha of [[], ["-alpha", "off"], ["-alpha", "set"]]) {
            it(`sync: evaluates ${input} alpha with ${alpha.join(" ") || "implicit alpha"}`, async () => {
                const exr = new Uint8Array(Buffer.from(fixtures[input === "alpha" ? "alpha" : "none-half"], "base64"));
                const source = input === "png" ? encodeImage(decodeImage(exr), { format: "png" }).data : exr;
                const original = decodeImage(source);
                expect(original.hasAlpha).toBe(input === "alpha");
                const files = new Map([["/input", source]]);

                const args = ["/input", ...alpha, "-channel", "A", "-evaluate", "Divide", "2", "+channel", "PNG32:/out.png"];
                const result = runConvertCliSync(args, files);
                expect(result.exitCode).toBe(0);
                const output = decodeImage(files.get("/out.png")!);
                const active = alpha[1] === "set" || (alpha[1] !== "off" && input !== "png");
                expect(Array.from(output.data)).toEqual(Array.from(original.data, (value, index) => index % 4 === 3 ? active ? Math.round(value / 2) : 255 : value));
            });
        }
    }
