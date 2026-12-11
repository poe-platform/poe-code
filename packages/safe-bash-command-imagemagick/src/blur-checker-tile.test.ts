import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// RGB8 output from ImageMagick 7.1.2-35 Q16-HDRI.
const cases = [
    { operator: "-gaussian-blur", geometry: "1x1", method: "checker-tile", expected: "7e7e7e" },
    { operator: "-gaussian-blur", geometry: "0x1", method: "checker-tile", expected: "7f7f7f" },
    { operator: "-gaussian-blur", geometry: "1x1", method: "background", expected: "cbcbcb" },
    { operator: "-gaussian-blur", geometry: "1x1", method: "tile", expected: "000000" },
    { operator: "-gaussian-blur", geometry: "1x1", method: "edge", expected: "000000" },
    { operator: "-blur", geometry: "1x1", method: "checker-tile", expected: "cdcdcd" },
    { operator: "-gaussian-blur", geometry: "0x1", method: "checker-tile", size: "2x3", expected: "717171717171636363636363717171717171" },
];

it.each(cases)(`sync: $operator $geometry with $method matches native`, async ({ operator, geometry, method, expected, size = "1x1" }) => {

    const files = new Map<string, Uint8Array>();
    const args = ["-size", size, "xc:black", "-background", "white", "-virtual-pixel", method,
        operator, geometry, "-depth", "8", "rgb:/out.rgb"];
    const stderr = "";
    const result = runMagickCliSync(args, files);
    expect(result, stderr).toMatchObject({ exitCode: 0 });
    const output = files.get("/out.rgb")!;
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
