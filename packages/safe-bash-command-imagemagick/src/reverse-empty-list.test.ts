import { expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { runMagickCliSync } from "./index.js";

    it.each([
        { name: "empty", input: ["-reverse", "xc:yellow"], valid: false },
        { name: "populated", input: ["xc:red", "xc:blue", "-reverse", "xc:yellow"], valid: true },
        { name: "empty group", input: ["xc:red", "xc:lime", "xc:blue", "xc:white", "(", "-reverse", ")", "xc:yellow"], valid: false },
    ])(`sync reverse handles $name list before writing`, async ({ input, valid }) => {
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["out", keep]]);

        const argumentValues = createCommandArguments([...input, "+append", "-depth", "8", "rgb:out"]);

        const result = runMagickCliSync(argumentValues.args, files);
        expect.soft(result.exitCode).toBe(valid ? 0 : 1);
        expect.soft(result.stderr)
            .toBe(valid ? "" : "magick: no images found for operation '-reverse'\n");
        expect(files.get("out"))
            .toEqual(valid ? Uint8Array.of(0, 0, 255, 255, 0, 0, 255, 255, 0) : keep);
    });
