import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    // ImageMagick 7.1.2-35 Q16-HDRI accepts forced comma geometry as a no-op.
    it.each([
        { geometry: "4,3!", shape: "5x4" },
        { geometry: "4,3", shape: undefined },
        { geometry: "4x3!", shape: "4x3" },
    ])(`adaptive resize handles $geometry (sync)`, async ({ geometry, shape }) => {
        const input = Uint8Array.from([
            ...new TextEncoder().encode("P6\n5 4\n255\n"),
            ...Array.from({ length: 60 }, (_, i) => (i * 53 + 11) % 256),
        ]);
        const files = new Map([["/im.ppm", input], ["/out", new TextEncoder().encode("KEEP")]]);

        const args = ["/im.ppm", ...(shape ? ["-set", "option:target", "4x3!"] : []),
            "-adaptive-resize", geometry, "-format", "%wx%h,%Wx%H%X%Y,%r", "info:/out"];

        const result = runMagickCliSync(args, files);
        const output = files.get("/out")!;
        expect(result.exitCode).toBe(shape ? 0 : 1);
        expect(result.stdout).toBe("");
        const error = result.stderr;
        if (shape) expect(error).toBe("");
        else expect(error).toContain("invalid argument for option '-adaptive-resize': 4,3");
        expect(new TextDecoder().decode(output)).toBe(shape ? `${shape},${shape}+0+0,DirectClass sRGB ` : "KEEP");
    });
