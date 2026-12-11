import { readImageMetadata } from "@poe-code/image-ast";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";
import fixtures from "./source-text-fixtures.json" with { type: "json" };

// Inputs and expected property values recorded with ImageMagick 7.1.2.
for (const [extension, fixture] of Object.entries(fixtures)) {

for (const write of [false, true]) {
    for (const operation of [[], ["-flop"], ["-strip"], ["-flop", "-strip"]]) {
      it(`preserves source text: ${extension}, sync, write=${write}, ${operation.join(" ")}`, async () => {
        const input = Buffer.from(fixture, "base64"), outputPath = `/output.${extension}`;

        const files = new Map([["/input", new Uint8Array(input)]]);
        const args = ["/input", ...operation, ...(write ? ["-write", outputPath, "null:"] : [outputPath])];
        {
          expect(await (runConvertCliSync(args, files)))
            .toEqual({ exitCode: 0, stdout: "", stderr: "" });
        }
        const output = files.get(outputPath)!;
        const properties = readImageMetadata(output).properties;
        expect((extension === "png" ? ["comment", "label", "asset"] : ["comment"]).map(key => properties?.[key] ?? "").join("|")).toBe(operation.includes("-strip") ? extension === "png" ? "||" : "" : extension === "png" ? "old-note|old-label|old-code" : "old-note");
      });
    }
  }

}
