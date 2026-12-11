// Legacy convert defers leading operators; convert-option-order.test.ts covers that contract.

import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: contrast needs an image at the operator's position.

    for (const option of ["-contrast", "+contrast"]) {
        it.each([
            ["before input", [option, "xc:#345caa"], false],
            ["deleted input", ["xc:blue", "-delete", "0", option, "xc:#345caa"], false],
            ["empty group", ["xc:blue", "(", option, "xc:#345caa", ")"], false],
            ["after input", ["xc:#345caa", option], true],
        ] as const)(`sync: ${option} %s preserves native status, pixels and warnings`, async (_placement, operation, valid) => {

            const args = [...operation, "-depth", "8", "rgb:-"];

            const result = runMagickCliSync(args, new Map());
            expect.soft(result.exitCode).toBe(valid ? 0 : 1);
            expect.soft(result.stdout).toBe("");
            expect.soft([...(result.stdoutBytes ?? [])]).toEqual(valid
                ? option === "-contrast" ? [0x37, 0x62, 0xb5] : [0x31, 0x56, 0x9f]
                : []);
            expect.soft(result.stderr).toBe(valid
                ? `magick: option has been replaced '${option}', use "${option[0]}level" at CLI arg ${args.indexOf(option) + 1}\n`
                : `magick: no images found for operation '${option}'\n`);
        });
    }
