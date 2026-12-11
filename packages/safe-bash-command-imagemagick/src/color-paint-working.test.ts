import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

for (const space of ["CMYK", "Lab", "DisplayP3"])
for (const method of ["point", "replace", "floodfill", "reset", ...(space === "CMYK" ? ["option"] : [])])
for (const output of ["working", "rgb"])
for (const width of [1, ...(method === "point" ? [2] : [])])
it(`sync: ${space} ${method} (${width} pixels) updates ${output} samples`, async () => {
    const files = new Map<string, Uint8Array>();

    const stdout: Uint8Array[] = [];

    const cmyk = space === "CMYK";
    const argv = ["-size", `${width}x1`, cmyk ? "xc:red" : "xc:#34a05c", "-colorspace", space, "-fill", cmyk ? "#0000ff80" : "#cf468380",
        ...(method === "option" ? ["-floodfill", "+0+0", "cmyk(0%,100%,100%,0%)"] : ["-draw", `color ${width - 1},0 ${method}`]),
        ...(output === "rgb" ? ["-colorspace", "sRGB"] : cmyk ? [] : ["-channel", "R", "-separate"]),
        "-depth", "8", output === "rgb" ? "rgba:-" : cmyk ? "cmyka:-" : "gray:-"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
    const painted = output === "working" ? cmyk ? [0, 0, 255, 0, 128] : [207]
        : cmyk ? [255, 255, 0, 128] : space === "Lab" ? [0, 234, 200, 128] : [225, 55, 132, 128];
    const original = output === "working" ? cmyk ? [0, 255, 255, 0, 255] : [space === "Lab" ? 150 : 85]
        : cmyk ? [255, 0, 0, 255] : [52, 160, 92, 255];
    expect([...bytes]).toEqual(width === 1 ? painted : [...original, ...painted]);
});
