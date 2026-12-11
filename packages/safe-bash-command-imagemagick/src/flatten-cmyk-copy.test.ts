import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI reference bytes.

for (const compose of ["Copy", "Src", "Over"])
it.each([
    { depth: 8, coder: "cmyka", hex: "0080d31740" },
    { depth: 8, coder: "rgba", hex: "e8742840" },
    { depth: 16, coder: "cmyka", hex: "00008000d3dc17174040" },
    { depth: 16, coder: "rgba", hex: "e8e8747428284040" }
])(`sync CMYK ${compose} flatten preserves $depth-bit $coder channels`, async ({ depth, coder, hex }) => {
    const files = new Map<string, Uint8Array>();

    const argv = ["xc:#e8742840", "-colorspace", "CMYK", "-background", "none", "-compose", compose,
        "-flatten", "-depth", String(depth), "-endian", "MSB", `${coder}:/out`];

    const result = runConvertCliSync(argv, files);
    expect(result.exitCode, JSON.stringify(result)).toBe(0);
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(hex);
});
