import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 requires an image in the current group for either mask form.

    for (const option of ["-write-mask", "+write-mask", "-read-mask", "+read-mask"]) {
        const mask = [option, ...(option.startsWith("-") ? ["xc:black"] : [])];
        it.each([
            { name: "before the first image", operations: [...mask, "xc:red"], hex: undefined },
            { name: "in an empty group", operations: ["xc:red", "(", ...mask, "xc:blue", ")"], hex: undefined },
            { name: "after deleting the last image", operations: ["xc:red", "+delete", ...mask, "xc:blue"], hex: undefined },
            { name: "after an image", operations: ["xc:red", ...mask], hex: "ff0000" },
            { name: "after an image in a group", operations: ["xc:red", "(", "xc:blue", ...mask, ")"], hex: "ff00000000ff" },
        ])(`sync: ${option} $name`, async ({ operations, hex }) => {
            const keep = new TextEncoder().encode("KEEP");
            const files = new Map([["/dest", keep]]);

            const argv = [...operations, "-depth", "8", "rgb:/dest"];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(hex === undefined ? 1 : 0);
            expect(result.stdout).toBe("");
            expect(result.stderr).toBe(hex === undefined
                ? `magick: no images found for operation '${option}'\n` : "");
            const output = files.get("/dest")!;
            expect(Buffer.from(output).toString("hex")).toBe(hex ?? "4b454550");
        });
    }
