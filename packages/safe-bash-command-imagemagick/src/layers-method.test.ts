import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each(["-merge", "_merge", "--merge", "-m-o-s-a-i-c", "_coalesce", "merge", "m-erge", "me_rge", "M-o_S-a_I-c"])(`sync validates -layers %s`, async method => {
        const bytes = new Uint8Array([...new TextEncoder().encode("P6\n3 2\n255\n"), ...Array.from({ length: 18 }, (_, i) => (i + 1) * 10)]);
        const files = new Map([["/in.ppm", bytes]]);

        const args = ["/in.ppm", "-layers", method, "-format", "%wx%h", "info:"];

        const result = runMagickCliSync(args, files);
        const invalid = method.startsWith("-") || method.startsWith("_");
        expect(result.exitCode).toBe(invalid ? 1 : 0);
        expect(result.stdout).toBe(invalid ? "" : "3x2");
        expect(result.stderr).toBe(invalid ? `magick: unrecognized layer method '-layers' '${method}'\n` : "");
    });
