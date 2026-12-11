import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: RGB16 converts unbounded inks before clamping RGB.
const tint = ["xc:#4278a280", "-colorspace", "CMYK", "-fill", "#d65541", "-tint", "30"];

it.each([
    { name: "direct RGBA16", before: [], after: [], depth: "16", coder: "rgba", expected: "9b72ffffffff8080" },
    { name: "direct RGB16", before: [], after: [], depth: "16", coder: "rgb", expected: "9b72ffffffff" },
    { name: "explicit sRGB", before: [], after: ["-colorspace", "sRGB"], depth: "16", coder: "rgba", expected: "9b72ffffffff8080" },
    { name: "explicit clamp", before: [], after: ["-clamp"], depth: "16", coder: "rgba", expected: "95a8ff8effff8080" },
    { name: "direct RGBA8", before: [], after: [], depth: "8", coder: "rgba", expected: "95ffff80" },
    { name: "packed RGBA10", before: [], after: [], depth: "10", coder: "rgba", expected: "95bfdffe02" },
    { name: "packed RGBA12", before: [], after: [], depth: "12", coder: "rgba", expected: "95aff8fff808" },
    { name: "unconverted CMYKA16", before: [], after: [], depth: "16", coder: "cmyka", expected: "6a570071000000008080" },
    { name: "stored chunk boundary", before: ["-size", "513x1"], after: [], depth: "16", coder: "rgba", expected: "9b72ffffffff8080".repeat(513) },
    { name: "intermediate RGBA16 write preserves inks", before: [], after: ["-depth", "16", "-write", "rgba:/preview"], depth: "16", coder: "cmyka", expected: "6a570071000000008080" },
])(`sync: $name`, async ({ before, after, depth, coder, expected }) => {
    const files = new Map<string, Uint8Array>();

    const argv = [...before, ...tint, ...after, "-depth", depth, "-endian", "MSB", `${coder}:-`];
    const stdout: Uint8Array[] = [];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});
