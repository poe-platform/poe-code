import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Complete RGBA8 output from ImageMagick 7.1.2-35 Q16-HDRI.
const cases = [
    { operator: "-blur", method: "background", expected: "0dbf16ff13c61dff" },
    { operator: "-gaussian-blur", method: "background", expected: "0dbd16ff14c41eff" },
    { operator: "-blur", method: "edge", expected: "202d3aff445566ff" },
    { operator: "-gaussian-blur", method: "edge", expected: "202d39ff445567ff" },
];

for (const vertical of [false, true])
for (const beforeInput of [false, true])
it.each(cases)(`sync: $operator uses $method pixels (vertical=${vertical}, beforeInput=${beforeInput})`, async ({ operator, method, expected }) => {
    const input = Buffer.concat([
        Buffer.from(`P6\n${vertical ? "1 2" : "2 1"}\n255\n`),
        Buffer.from([10, 20, 30, 90, 110, 130]),
    ]);
    const files = new Map([["/in.ppm", input]]);

    const settings = ["-background", "lime", "-virtual-pixel", method];
    const args = [...(beforeInput ? settings : []), "/in.ppm", "-alpha", "set", ...(beforeInput ? [] : settings),
        operator, "1x1",
        // Later settings must not alter the preceding blur.
        "-background", "red", "-virtual-pixel", "white", "-depth", "8", "rgba:/out.rgba"];
    const stderr = "";
    const result = runMagickCliSync(args, files);
    expect(result, stderr).toMatchObject({ exitCode: 0 });
    const output = files.get("/out.rgba")!;
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
