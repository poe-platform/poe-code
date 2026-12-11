import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { runConvertCliSync } from "./index.js";

    for (const operation of ["+smush", "-smush"]) {
        it.each([
            { gap: "1bad" }, { gap: "1x2bad" }, { gap: "1.9junk" },
            { gap: "1.9", size: 5 }, { gap: "2x3", size: 6 },
            { gap: "1/2", size: 5 }, { gap: "1,2", size: 5 },
            { gap: "1e2", size: 5 }, { gap: "1%", size: 5 },
        ])(`sync ${operation} validates the entire gap $gap`, async ({ gap, size }) => {
            const argumentValues = createCommandArguments(["-size", "2x2", "xc:red", "xc:blue", operation, gap, "out.png"]);

            const files = new Map<string, Uint8Array>();

            const result = runConvertCliSync(argumentValues.args, files);
            if (size === undefined) {
                expect(result.exitCode).not.toBe(0);
                expect(result.stderr).toContain("Invalid smush geometry");
                expect(files.has("out.png")).toBe(false);
            } else {
                expect(result.exitCode).toBe(0);
                const output = files.get("out.png")!;
                const image = decodeImage(output);
                expect([image.width, image.height]).toEqual(operation === "+smush" ? [size, 2] : [2, size]);
            }
        });
    }
