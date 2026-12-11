import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const channels of [[], ["-channel", "RGB"]]) {
        for (const operator of ["-black-threshold", "-white-threshold"]) {
            it.each([
                { add: "32", cutoff: "39337", output: ["-depth", "8", "rgb:out"], black: "000000999999", white: "999999ffffff" },
                { add: "0.25", cutoff: "39321.125", output: ["-precision", "14", "-format", "%k:%[fx:p{0,0}.b*65535],%[fx:p{1,0}.b*65535]", "info:"], black: "2:0,39321.25", white: "2:39321,65535" },
            ])(`sync: ${channels.join(" ")} ${operator} preserves computed $add quantum samples`, async ({ add, cutoff, output, black, white }) => {
                const files = new Map<string, Uint8Array>();

                const argv = ["-size", "1x1", "xc:#999999", "(", "+clone", "-evaluate", "add", add, ")", "+append", ...channels, operator, cutoff, ...output];

                const result = runConvertCliSync(argv, files);
                expect(result.exitCode).toBe(0);
                expect(result.stderr).toBe("");
                const actual = output.at(-1) === "info:" ? (result.stdout)
                    : Buffer.from(files.get("out")!).toString("hex");
                expect(actual).toBe(operator === "-black-threshold" ? black : white);
            });
        }
    }
