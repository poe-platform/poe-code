import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = Buffer.from("50360a3220310a3235350a0a141e5a6e82", "hex");

    for (const operation of [["-flatten"], ["-mosaic"], ["-layers", "merge"], ["-layers", "flatten"], ["-layers", "mosaic"], []]) {
        for (const output of ["-", "ppm:-", "info:"]) {
            it(`sync: ${operation.join(" ") || "input control"} preserves input metadata for ${output}`, async () => {
                const args = ["/in.ppm", ...(operation.length ? ["-repage", "3x1+1+0", "(", "xc:red", "-repage", "3x1+2+0", ")", ...operation] : []),
                    ...(output === "info:" ? ["-format", "%f|%m|%G|%b"] : []), output];
                const files = new Map<string, Uint8Array>([["/in.ppm", input]]);

                const result = runConvertCliSync(args, files);
                expect(result.exitCode).toBe(0);
                expect((result.stderr)).toBe("");
                const expected = output === "info:" ? "in.ppm|PPM|2x1|17B"
                    : operation.includes("merge") ? "50360a3220310a3235350a0a141eff0000"
                    : operation.length ? "50360a3320310a3235350affffff0a141eff0000" : input.toString("hex");
                const actual = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? Buffer.from(result.stdoutBytes)
                    : Buffer.from(typeof result.stdout === "string" ? result.stdout : "");
                expect(output === "info:" ? actual.toString() : actual.toString("hex")).toBe(expected);
            });
        }
    }
