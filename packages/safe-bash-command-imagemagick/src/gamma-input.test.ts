// Legacy convert defers leading operators; convert-option-order.test.ts covers that contract.

import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each(["-gamma", "+gamma"])(`sync: requires a current image for %s and preserves output on failure`, async option => {
        for (const placement of ["before", "deleted", "after"] as const) {
            const original = new TextEncoder().encode("KEEP");
            const files = new Map([["out", original]]);

            const input = "xc:#4080c080";
            const args = [...(placement === "after" ? [input, option, "2"] : [
                ...(placement === "deleted" ? [input, "+delete"] : []), option, "2", input
            ]), "-depth", "8", "rgba:out"];

            const result = runMagickCliSync(args, files);
            const output = files.get("out");
            expect.soft(result.exitCode).toBe(placement === "after" ? 0 : 1);
            expect.soft(result.stdout).toBe("");
            if (placement === "after") {
                expect.soft(result.stderr).toBe("");
                expect.soft(output).toEqual(Uint8Array.from(option === "-gamma" ? [128, 181, 221, 181] : [16, 64, 145, 64]));
            } else {
                expect.soft(result.stderr).toContain(`no images found for operation '${option}'`);
                expect.soft(output).toEqual(original);
            }
        }
    });
