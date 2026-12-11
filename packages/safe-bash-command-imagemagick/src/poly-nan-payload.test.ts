import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI keeps NaN samples through subsequent arithmetic.

    it.each(["nan,1", "nan(1),1", "nan(abc),1", "nan(),1", "+NaN(_a1),1", "-NAN(0Xff),1", "1,nan(abc)"])(`sync: retains NaN payload terms %s`, async terms => {

        const args = ["xc:#802040", "-poly", terms, "-evaluate", "add", "30%", "-depth", "8", "rgba:-"];
        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(bytes).toString("hex")).toBe("000000ff");
    });
