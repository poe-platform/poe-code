import { readFileSync } from "node:fs";
import { readImageMetadata, decodeImage } from "@poe-code/image-ast";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

for (const format of ["gif", "tiff"] as const) {
    const input = `input.${format}`, output = `output.${format}`;
    const fixture = readFileSync(new URL(`./fixtures/input-scenes.${format}`, import.meta.url));

for (const spec of format === "tiff" ? ["9", "-9", "1,9", "5-2", "-9-2"] : ["9", "-9", "1,9", "5-2", "-9-2", "1-9", "-1", "3-1", ""]) {
        it(`sync: ${format} input scenes [${spec}] preserve invalid destinations and select valid frames`, async () => {
            const bytes = new Uint8Array(fixture);
            const files = new Map([[input, bytes], [output, bytes]]);

            const args = [spec ? `${input}[${spec}]` : input, output];
            let stderr = "";
            const result = runConvertCliSync(args, files);
            if (typeof result.stderr === "string") stderr = result.stderr;
            const actual = files.get(output)!;
            const valid = ["1-9", "-1", "3-1", ""].includes(spec);
            expect(result.exitCode, stderr).toBe(valid ? 0 : 1);
            if (!valid) {
                expect(stderr).toContain("invalid image index");
                expect(actual).toEqual(bytes);
            } else {
                const expected = spec === "1-9" ? [1, 2, 3] : spec === "-1" ? [3] : spec === "3-1" ? [3, 2, 1] : [0, 1, 2, 3];
                expect(readImageMetadata(actual).pages).toBe(expected.length);
                for (const [page, index] of expected.entries()) {
                    const frame = decodeImage(actual, { page });
                    expect(frame).toMatchObject({ width: 4, height: 3 });
                    expect(Array.from(frame.data.slice(0, 4))).toEqual([[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255]][index]);
                    expect(readImageMetadata(actual).delay?.[page]).toBe([70, 110, 170, 230][index]);
                }
            }
        });
    }

}
