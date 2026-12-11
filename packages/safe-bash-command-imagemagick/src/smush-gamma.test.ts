import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI retains the first image's gamma.

    for (const operation of ["-smush", "+smush", undefined]) {
        it.each([false, true])(`sync ${operation ?? "unjoined"}: first image gamma adjusted=%s`, async adjusted => {
            const argv = ["(", "-size", "2x3", "xc:#8040c080", ...(adjusted ? ["-gamma", "2"] : []), ")",
                "-size", "3x2", "xc:#30905040", ...(operation ? [operation, "0"] : []), "-format", "%[gamma];", "info:out"];

            const previous = new TextEncoder().encode("KEEP");
            const files = new Map([["out", previous]]);

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("out")!;
            expect(new TextDecoder().decode(output)).toBe(`${adjusted ? "0.909091" : "0.454545"};${operation ? "" : "0.454545;"}`);
        });
    }
