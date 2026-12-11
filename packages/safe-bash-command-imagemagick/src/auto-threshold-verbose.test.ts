import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const [method, threshold, mask] of [
        ["Otsu", "21.1765%", [255, 255, 0]],
        ["Triangle", "7.45098%", [255, 255, 0]],
        ["Kapur", "0%", [255, 255, 255]],
    ] as const) {
        for (const output of ["null:", "info:"]) it.each(["true", "yes", "1", "false", "0", undefined])(`sync: ${method} verbose=%s to ${output} preserves the mask and property`, async verbose => {

            const files = new Map<string, Uint8Array>();
            const argv = ["xc:red", "xc:green", "xc:blue", "+append",
                ...(verbose === undefined ? [] : ["-define", `auto-threshold:verbose=${verbose}`]),
                "-auto-threshold", method, "-depth", "8", "-write", "gray:/mask",
                "-format", "mask=%[auto-threshold:threshold]", output];

            const result = runConvertCliSync(argv, files);
            expect(result).toMatchObject({
                exitCode: 0, stderr: "",
                stdout: `${["true", "yes", "1"].includes(verbose ?? "") ? threshold + "\n" : ""}${output === "info:" ? "mask=" + threshold : ""}`,
            });
            expect([...(files.get("/mask")!)]).toEqual(mask);
        });
    }
