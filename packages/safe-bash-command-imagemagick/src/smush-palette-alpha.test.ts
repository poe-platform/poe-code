import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI retains Palette source alpha when smushing.

for (const direction of ["+smush", "-smush"])
for (const type of ["Palette", "PaletteAlpha"])
it.each([
    { name: "transparent background", background: "none", tail: [], coder: "rgba", expected: "12345678" },
    { name: "blue background", background: "blue", tail: [], coder: "rgba", expected: "0818afff" },
    { name: "extracted alpha", background: "none", tail: ["-alpha", "extract"], coder: "gray", expected: "78" },
])(`sync ${direction} ${type}: $name`, async ({ background, tail, coder, expected }) => {
    const argv = ["xc:#12345678", "-type", type, "-background", background, direction, "0", ...tail, "-depth", "8", `${coder}:/out`];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
