import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";
import fixtures from "./source-text-fixtures.json" with { type: "json" };

const magick = process.env.IMAGEMAGICK_TEST_BINARY ?? "magick";

// Fixtures and the independent output oracle use ImageMagick, never our codecs.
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
        const format = extension === "png" ? "%[comment]|%[label]|%[asset]" : "%[comment]";
        const native = spawnSync(magick, ["identify", "-quiet", "-format", format, "-"], { input: output, encoding: "utf8" });
        expect(native.status, native.stderr).toBe(0);
        expect(native.stdout).toBe(operation.includes("-strip") ? extension === "png" ? "||" : "" : extension === "png" ? "old-note|old-label|old-code" : "old-note");
      });
    }
  }

}
