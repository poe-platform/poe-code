import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";
import fixtures from "./ordered-dither-storage-fixtures.json" with { type: "json" };

// Native level-one dithering preserves pixels but promotes indexed images to
// DirectClass, so subsequent solarize respects the selected channel.

    for (const fixture of fixtures.cases) {
        it(`sync: ${fixture.source} ${fixture.args.join(" ") || "control"}`, async () => {
            const input = Buffer.from(fixtures.sources[fixture.source as keyof typeof fixtures.sources], "base64");
            const files = new Map<string, Uint8Array>([["/in.png", input]]);

            const args = ["/in.png", ...fixture.args, "-write", "PNG32:/out.png", "-format", "%r", "info:"];

            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("/out.png")!;
            expect(Buffer.from(decodeImage(output).data).toString("base64")).toBe(fixture.rgba);
            expect(((typeof result.stdout === "string" ? result.stdout : "")).trim()).toBe(fixture.storage.trim());
        });
    }
