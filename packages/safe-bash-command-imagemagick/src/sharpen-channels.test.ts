import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, complete -depth 8 rgba:- output.
const cases = [
    { name: "alpha", selection: ["-channel", "A"], rgba: "5040606fa08090d1" },
    { name: "red", selection: ["-channel", "R"], rgba: "2c406080ad8090c0" },
    { name: "RGB", selection: ["-channel", "RGB"], rgba: "2c234b80ad8a98c0" },
    { name: "RGBA", selection: ["-channel", "RGBA"], rgba: "2c234b6fad8a98d1" },
    { name: "Default", selection: ["-channel", "Default"], rgba: "2c234b6fad8a98d1" },
    { name: "implicit default", selection: [], rgba: "2c234b6fad8a98d1" },
    { name: "reset selection", selection: ["-channel", "A", "+channel"], rgba: "2c234b6fad8a98d1" },
];

it.each(cases)(`sharpens only selected channels (sync, $name)`, async ({ selection, rgba }) => {
    const files = new Map<string, Uint8Array>();

    const tokens = ["xc:#50406080", "xc:#a08090c0", "+append", ...selection,
        "-sharpen", "0x1", "+channel", "-depth", "8", "rgba:/out"];

    const result = runConvertCliSync(tokens, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(rgba);
});
