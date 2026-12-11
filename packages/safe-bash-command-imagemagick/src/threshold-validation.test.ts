import { expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    for (const operator of ["-threshold", "-black-threshold", "-white-threshold"]) {
        it.each(["bad", "50%junk", "50%"])(`sync ${operator} validates %s before replacing output`, async threshold => {
            const input = encodeImage({ width: 1, height: 1, data: Uint8Array.from([100, 150, 200, 160]), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data;
            const destination = new TextEncoder().encode("keep");
            const files = new Map([["input.png", input], ["out.png", destination]]);

            const argv = ["input.png", "-channel", "RGB", operator, threshold, "out.png"];

            const result = runConvertCliSync(argv, files);
            const output = files.get("out.png");
            if (threshold === "50%") {
                expect(result.exitCode).toBe(0);
                expect(output).not.toEqual(destination);
            } else {
                expect(result.exitCode).toBe(1);
                expect(result.stderr).toContain(operator);
                expect(output).toEqual(destination);
            }
        });
    }
