import { expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { runMagickCliSync } from "./index.js";

    for (const operation of ["+delete", "-delete"]) {
        it.each(["empty", "group", "nonempty"])(`sync ${operation} handles a %s list before writing`, async scenario => {
            const keep = new TextEncoder().encode("KEEP");
            const files = new Map([["out", keep]]);

            const argumentValues = createCommandArguments([
                ...(scenario === "group" ? ["xc:red", "xc:lime", "xc:blue", "xc:white", "("]
                    : scenario === "nonempty" ? ["xc:red", "xc:blue"] : []),
                operation, ...(operation === "-delete" ? ["0"] : []),
                ...(scenario === "group" ? [")"] : []),
                "xc:yellow", "+append", "-depth", "8", "rgb:out"
            ]);

            const result = runMagickCliSync(argumentValues.args, files);
            const valid = scenario === "nonempty";
            expect.soft(result.exitCode).toBe(valid ? 0 : 1);
            const diagnostic = result.stderr;
            if (valid) expect.soft(diagnostic).toBe("");
            else expect.soft(diagnostic).toContain(`no images found for operation '${operation}'`);
            const expected = operation === "+delete" ? [255, 0, 0, 255, 255, 0] : [0, 0, 255, 255, 255, 0];
            expect(files.get("out"))
                .toEqual(valid ? Uint8Array.from(expected) : keep);
        });
    }
