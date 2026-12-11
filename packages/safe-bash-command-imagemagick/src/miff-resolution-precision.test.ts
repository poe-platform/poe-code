import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([undefined, "4", "10"])(`uses six significant digits only when writing MIFF (sync, precision=%s)`, async precision => {
        const input = Buffer.concat([Buffer.from("P6\n8 5\n255\n"), Uint8Array.from({ length: 120 }, (_, i) => (13 * i + 9) % 256)]);
        const files = new Map([["/in.ppm", input]]);

        const args = ["/in.ppm", "-units", "PixelsPerInch", "-density", "12.3456789x98.7654321",
            ...(precision === undefined ? [] : ["-precision", precision]), "-write", "/out.miff", "-format", "%x|%y|%U", "info:"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("12.345678899999999|98.765432099999998|PixelsPerInch");
        const bytes = files.get("/out.miff")!;
        // ImageMagick 7.1.2-35 Q16-HDRI writes this field independently of -precision.
        expect(new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(26)))).toContain("resolution=12.3457x98.7654\n");
        expect(runConvertCliSync(["/out.miff", "-format", "%x|%y|%U", "info:"], new Map([["/out.miff", bytes]])))
            .toEqual({ exitCode: 0, stdout: "12.345700000000001|98.7654|PixelsPerInch", stderr: "" });
    });
