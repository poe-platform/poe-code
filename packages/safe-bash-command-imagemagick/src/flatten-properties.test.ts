import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const operation of [[], ["-flatten"], ["-layers", "flatten"], ["-layers", "merge"], ["-mosaic"], ["-layers", "mosaic"]]) {
        const cases = [
            { input: ["xc:#3070b080", "-set", "label", "primary"], format: "%[colorspace] %x %y %U %[gamma] <%l> <%[custom:key]>", expected: "sRGB 72 72 Undefined 0.454545 <primary> <>" },
            { input: ["xc:#3070b080", "-set", "custom:key", "hello"], format: "%[colorspace] %x %y %U %[gamma] <%l> <%[custom:key]>", expected: "sRGB 72 72 Undefined 0.454545 <> <hello>" },
            ...(operation.length ? [{ input: ["(", "xc:red", "-set", "label", "bottom", "-set", "note", "first", "-units", "PixelsPerInch", "-density", "123x87", "-set", "gamma", "0.8", ")", "(", "xc:blue", "-set", "label", "top", "-set", "note", "second", "-units", "PixelsPerCentimeter", "-density", "41x37", "-set", "gamma", "0.6", ")"], format: "<%l> <%[note]> %x %y %U %[gamma]", expected: "<bottom> <first> 41 37 PixelsPerCentimeter 0.8" }] : []),
        ];
        it.each(cases)(`sync ${operation.join(" ") || "control"} retains metadata: $expected`, async ({ input, format, expected }) => {
            const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

            const args = [...input, ...operation, "-format", format, "info:/out"];
            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("/out")!;
            expect(new TextDecoder().decode(output)).toBe(expected);
        });
    }
