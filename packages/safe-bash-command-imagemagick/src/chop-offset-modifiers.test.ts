import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: modifiers between offsets preserve both coordinates.

    for (const output of ["info", "rgb"] as const) {
        it.each(["1x1+1+1", "1x1+1!+1", "1x1+1^+1", "1x1+1#+1"])(
            `chops %s with native pixels and page geometry (sync, ${output})`, async geometry => {
                const input = new Uint8Array([...new TextEncoder().encode("P6\n6 5\n255\n"), ...Array.from({ length: 90 }, (_, i) => i)]);
                const files = new Map([["/in.ppm", input]]);

                const argv = ["/in.ppm", "-repage", "4x3+1+1", "-gravity", "Center", "-chop", geometry,
                    ...(output === "info" ? ["-format", "%wx%h %g"] : ["-depth", "8"]), `${output}:/out`];

                const result = runMagickCliSync(argv, files);
                expect(result.exitCode).toBe(0);
                const bytes = files.get("/out")!;
                expect(output === "info" ? new TextDecoder().decode(bytes) : Buffer.from(bytes).toString("hex")).toBe(output === "info"
                    ? "5x4 3x2+1+1"
                    : "0001020304050607080c0d0e0f101112131415161718191a1e1f202122232425262728292a2b2c30313233343548494a4b4c4d4e4f50545556575859");
                expect(result.stderr).toBe("");
            },
        );
    }
