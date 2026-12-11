import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each(["1, ,2", "1,,2", "1,2"])(`skips empty duplicate scene fields in sync: %s`, async spec => {

        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const args = ["xc:red", "xc:lime", "xc:blue", "xc:white", "-duplicate", spec, "+append", "-depth", "8", "rgb:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        // Native ImageMagick 7.1.2-35 Q16-HDRI appends the selected blue frame.
        expect(Buffer.from(output).toString("hex")).toBe("ff000000ff000000ffffffff0000ff");
    });
