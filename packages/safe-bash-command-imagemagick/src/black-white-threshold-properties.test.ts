import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const operator of ["-black-threshold", "-white-threshold"]) {
        it.each(["%w0000", "50000", "%[fx:w*10000]", "%50"])(`sync ${operator} expands %s`, async cutoff => {
            const input = Buffer.concat([Buffer.from("P5\n5 1\n255\n"), Buffer.from([0, 64, 127, 192, 255])]);
            const files = new Map<string, Uint8Array>([["/in.pgm", input]]);

            const argv = ["/in.pgm", "-channel", "RGB", operator, cutoff, "-depth", "8", "rgb:/out.rgb"];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("/out.rgb")!;
            const expected = cutoff === "%50"
                ? operator === "-black-threshold" ? [0, 64, 127, 192, 255] : [0, 255, 255, 255, 255]
                : operator === "-black-threshold" ? [0, 0, 0, 0, 255] : [0, 64, 127, 192, 255];
            expect([...output]).toEqual(expected.flatMap(value => [value, value, value]));
            if (cutoff === "%50") expect(result.stderr).toContain("unknown image property");
        });
    }
