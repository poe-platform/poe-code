import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const option of ["-region", "+region"]) {
        const operation = option === "-region" ? [option, "1x1+0+0"] : [option];
        it.each([
            { name: "before input", operands: [...operation, "xc:red"] },
            { name: "empty group", operands: ["xc:red", "(", ...operation, "xc:blue", ")"] },
            { name: "after deletion", operands: ["xc:red", "+delete", ...operation, "xc:blue"] },
            { name: "after input", operands: ["xc:red", ...operation], pixels: [255, 0, 0] },
            { name: "populated group", operands: ["xc:red", "(", "xc:blue", ...operation, ")"], pixels: [255, 0, 0, 0, 0, 255] },
            { name: "cloned parent", operands: ["xc:red", "(", "+clone", ...operation, ")"], pixels: [255, 0, 0, 255, 0, 0] },
        ])(`sync: ${option} $name`, async ({ operands, pixels }) => {
            const keep = new TextEncoder().encode("KEEP");
            const files = new Map([["/out", keep]]);

            const argv = [...operands, "-depth", "8", "rgb:/out"];

            let stderr = "";
            const result = runMagickCliSync(argv, files);
            if (typeof result.stderr === "string") stderr = result.stderr;
            const output = files.get("/out")!;
            if (pixels) {
                expect(result.exitCode, stderr).toBe(0);
                expect(stderr).toBe("");
                expect([...output]).toEqual(pixels);
            } else {
                expect(result.exitCode).toBe(1);
                expect(stderr).toContain(`no images found for operation '${option}'`);
                expect(output).toEqual(keep);
            }
        });
    }
