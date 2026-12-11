import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";
import fixtures from "./colorize-palette-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI promotes indexed images even at colorize 0.
// Native PNG32 outputs were decoded with magick output.png -depth 8 rgba:-.

    for (const fixture of fixtures.cases) {
        it(`sync: ${fixture.source} ${fixture.args.join(" ") || "control"}`, async () => {
            const input = Buffer.from(fixtures.sources[fixture.source as keyof typeof fixtures.sources], "base64");
            const files = new Map<string, Uint8Array>([["/in.png", input]]);

            const args = ["/in.png", ...fixture.args, "-write", "PNG32:/out.png", "-format", "%r", "info:"];

            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("/out.png")!;
            expect(Buffer.from(decodeImage(output).data).toString("base64")).toBe(fixture.rgba);
            expect(((typeof result.stdout === "string" ? result.stdout : "")).trim()).toBe(fixture.storage);
        });
    }
