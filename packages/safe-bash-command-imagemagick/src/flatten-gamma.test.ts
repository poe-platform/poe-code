import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const operation of [[], ["-flatten"], ["-layers", "flatten"], ["-layers", "merge"], ["-mosaic"], ["-layers", "mosaic"]]) {
        it.each([undefined, "0.8"])(`sync ${operation.join(" ") || "no flatten"} preserves gamma %s`, async gamma => {
            const files = new Map<string, Uint8Array>([["/out", Buffer.from("KEEP")]]);

            const args = ["xc:#3070b080", ...(gamma ? ["-set", "gamma", gamma] : []), ...operation,
                "-format", "%[colorspace] %x %y %U %[gamma] <%l> <%[custom:key]>", "info:/out"];
            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("/out")!;
            expect(new TextDecoder().decode(output)).toBe(`sRGB 72 72 Undefined ${gamma ?? "0.454545"} <> <>`);
        });
    }
