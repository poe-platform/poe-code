import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 treats an omitted percentage width as 100%.

    it.each([
        ["x50%", "4x2 4,2,+0,+0"],
        ["100x50%", "4x2 4,2,+0,+0"],
        ["0x50%", "4x2 4,2,+0,+0"],
        ["50%", "2x2 2,2,+0,+0"],
        ["x25%", "4x1 4,1,+0,+0"],
        ["100x25%", "4x1 4,1,+0,+0"],
    ])(`preserves extent percentage axes for %s (sync)`, async (geometry, expected) => {
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const argv = ["-size", "4x3", "xc:#4080c080", "-extent", geometry,
            "-format", "%wx%h %W,%H,%X,%Y", "info:out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
