import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixtures from "./evaluate-sequence-noise-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI, MAGICK_THREAD_LIMIT=1, decoded RGBA8.
for (const scenario of fixtures)

    it.each(scenario.cases)(`sync ${scenario.name}: sequence $operation seed=$seed channel=$channel frames=$count`, async fixture => {
        const files = new Map<string, Uint8Array>();

        const paths = scenario.inputs.slice(0, fixture.count).map((_, index) => `/in${index}.png`);
        for (const [index, path] of paths.entries()) {
            const bytes = Buffer.from(scenario.inputs[index]!, "hex");
            files.set(path, bytes);

        }
        const argv = ["-seed", String(fixture.seed), ...paths, ...(fixture.channel ? ["-channel", fixture.channel] : []), "-evaluate-sequence", fixture.operation, scenario.depth === 16 ? "PNG64:/out.png" : "PNG32:/out.png"];
        for (let repeat = 0; repeat < 2; repeat++) {

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("/out.png")!;
            const image = decodeImage(output);
            expect([...(scenario.depth === 16 ? image.data16! : image.data)]).toEqual(fixture.expected);
        }
    });
