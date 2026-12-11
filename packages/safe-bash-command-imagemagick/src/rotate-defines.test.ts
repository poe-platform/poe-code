import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixtures from "./rotate-defines-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: input.png [options] -rotate 30 PNG32:output.png.
const input = Buffer.from(fixtures.input, "base64");
const cases = [
    ...fixtures.cases,
    ...["blur", "lobes"].map(key => ({
        label: `reset ${key}`,
        options: ["-define", `filter:${key}=2`, "+define", `filter:${key}`],
        rgba: fixtures.cases[0]!.rgba
    }))
];

    it.each(cases)(`applies default rotation filter defines: $label (sync)`, async ({ options, rgba }) => {
        const files = new Map([["input.png", input]]);

        const args = ["input.png", ...options, "-rotate", "30", "PNG32:out.png"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const output = decodeImage(files.get("out.png")!);
        expect([output.width, output.height]).toEqual([12, 11]);
        expect(output.virtualCanvas).toEqual({ width: 12, height: 11, x: -2, y: -3 });
        expect([...output.data]).toEqual([...Buffer.from(rgba, "base64")]);
    });
