import { expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI results for omitted resize axes.

    it.each([
        { geometry: "x", settings: ["-set", "option:target", "4x3!"], shape: "1x1" },
        { geometry: "1x1!", settings: ["-set", "option:target", "4x3!"], shape: "1x1" },
        { geometry: "x!", settings: [], shape: "5x4" },
        { geometry: "x3", settings: [], shape: "4x3" },
    ])(`adaptive-resize resolves $geometry (sync)`, async ({ geometry, settings, shape }) => {
        const input = Uint8Array.from([
            ...new TextEncoder().encode("P6\n5 4\n255\n"),
            ...Array.from({ length: 60 }, (_, i) => (i * 53 + 11) % 256),
        ]);
        const files = new Map([["/im.ppm", input], ["/out", new TextEncoder().encode("KEEP")]]);

        const argumentValues = createCommandArguments([
            "/im.ppm", ...settings, "-adaptive-resize", geometry,
            "-format", "%wx%h,%Wx%H%X%Y,%r", "info:/out",
        ]);

        const result = runMagickCliSync(argumentValues.args, files);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(`${shape},${shape}+0+0,DirectClass sRGB `);
    });
