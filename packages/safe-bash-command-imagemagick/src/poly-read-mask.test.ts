import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI retains a zero-filled read-mask channel after -poly.

    it.each([
        { placement: "first", grouped: true, clear: false, expected: "0" },
        { placement: "second", grouped: true, clear: false, expected: "0" },
        { placement: "first", grouped: false, clear: false, expected: "0" },
        { placement: "first", grouped: false, clear: true, expected: "0.376471" },
        { placement: "second", grouped: true, clear: true, expected: "0.376471" },
        { placement: "none", grouped: true, clear: false, expected: "0.376471" },
        { placement: "first", grouped: false, clear: false, operation: ["-evaluate-sequence", "mean"], expected: "0" },
        { placement: "second", grouped: true, clear: false, operation: ["-poly", "1,1"], expected: "0" },
    ])(`sync: reduces $placement read mask (grouped=$grouped, clear=$clear, $operation)`, async ({ placement, grouped, clear, operation = ["-poly", ".5,1,.5,1"], expected }) => {

        const args = ["(", "xc:#802040", ...(placement === "first" ? ["-read-mask", "xc:white"] : []), ")",
            ...(grouped ? ["("] : []), "xc:#40a0e0", ...(placement === "second" ? ["-read-mask", "xc:white"] : []), ...(grouped ? [")"] : []),
            ...operation, ...(clear ? ["+read-mask"] : []), "-format", "%[fx:mean.r]", "info:-"];
        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(expected);
    });
