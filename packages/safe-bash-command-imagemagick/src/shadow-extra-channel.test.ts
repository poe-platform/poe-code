import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick Q16-HDRI: shadow pads extra channels with zero without blurring them.

    for (const output of ["samples", "dimensions"]) it.each([
        { shadow: [], width: 2, height: 1, samples: [0, 255] },
        { shadow: ["-shadow", "80x0+0+0"], width: 2, height: 1, samples: [0, 255] },
        { shadow: ["-shadow", "80x1+0+0"], width: 6, height: 5,
            samples: Array.from({ length: 30 }, (_, index) => index === 15 ? 255 : 0) },
    ])(`preserves extra channel samples on the shadow canvas $shadow (sync, ${output})`, async ({ shadow, width, height, samples }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "2x1", "xc:black", "xc:black", "xc:black", "xc:white", "gradient:black-white",
            "-combine", ...shadow, "-channel", "10", "-separate", "+channel",
            ...(output === "dimensions" ? ["-format", "%wx%h", "info:/out"] : ["-depth", "8", "gray:/out"])];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode, String(result.stderr)).toBe(0);

        const data = files.get("/out")!;
        if (output === "dimensions") expect(new TextDecoder().decode(data)).toBe(`${width}x${height}`);
        else expect(Array.from(data)).toEqual(samples);
    });
