import { expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { runMagickCliSync } from "./index.js";

    for (const operation of ["-append", "+append"]) {
        it.each(["empty", "deleted", "group", "single"])(`sync ${operation} handles a %s list before writing`, async scenario => {
            const keep = new TextEncoder().encode("KEEP");
            const files = new Map([["out", keep]]);

            const input = ["-size", "2x1", "xc:#2060b080"];
            const argumentValues = createCommandArguments([
                ...(scenario === "deleted" ? ["xc:blue", "+delete"] : scenario === "group" ? ["xc:blue", "("] : []),
                ...(scenario === "single" ? [...input, operation] : [operation, ...input]),
                ...(scenario === "group" ? [")"] : []), "-depth", "8", "rgba:out"
            ]);

            const result = runMagickCliSync(argumentValues.args, files);
            // Native magick rejects the empty current list, even if a later input follows.
            const valid = scenario === "single";
            expect.soft(result.exitCode).toBe(valid ? 0 : 1);
            const diagnostic = result.stderr;
            if (valid) expect.soft(diagnostic).toBe("");
            else expect.soft(diagnostic).toContain(`no images found for operation '${operation}'`);
            expect(files.get("out"))
                .toEqual(valid ? Uint8Array.of(0x20, 0x60, 0xb0, 0x80, 0x20, 0x60, 0xb0, 0x80) : keep);
        });
    }
