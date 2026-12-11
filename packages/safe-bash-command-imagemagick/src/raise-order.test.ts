import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const option of ["-raise", "+raise"]) {
        for (const beforeInput of [true, false]) {
            it(`${option} requires preceding input, sync, beforeInput=${beforeInput}`, async () => {
                const original = new TextEncoder().encode("KEEP");
                const files = new Map([["out", original]]);

                const input = ["-size", "8x6", "xc:#7040b080"], operation = [option, "2x1"];
                const args = [...(beforeInput ? [...operation, ...input] : [...input, ...operation]), "-crop", "2x2+0+0", "-depth", "8", "rgba:out"];

                const result = runMagickCliSync(args, files);
                expect(result.exitCode).toBe(beforeInput ? 1 : 0);
                if (beforeInput) expect(result.stderr).toContain(`no images found for operation '${option}'`);
                const output = files.get("out")!;
                expect(Buffer.from(output).toString("hex")).toBe(beforeInput ? "4b454550"
                    : option === "-raise" ? "b39ad5bcb39ad5bc9471c4a09471c4a0" : "3b225d443b225d445330835f5330835f");
            });
        }
    }
