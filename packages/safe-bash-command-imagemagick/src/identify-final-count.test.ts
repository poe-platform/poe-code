import { expect, it } from "vitest";

import { runConvertCliSync, runIdentifyCliSync } from "./index.js";

for (const extension of ["gif", "tiff", "png"])

it.each(extension === "png" ? [{ suffixes: [""], expected: "1\n" }] : [
    { suffixes: ["[1]"], expected: "1\n|0|1|1" },
    { suffixes: ["[1,0]"], expected: "|0|1|22\n|1|0|2" },
    { suffixes: ["[0-1]"], expected: "|0|0|22\n|1|1|2" },
    { suffixes: [""], expected: "|0|0|22\n|1|1|2" },
    { suffixes: ["[1]", "[0]"], expected: "1\n|0|1|11\n|0|0|1" },
    { suffixes: ["", ""], expected: "|0|0|22\n|1|1|2|0|0|22\n|1|1|2" }
])(`identify emits the final selected list count (${extension}, sync): $suffixes`, async ({ suffixes, expected }) => {
    const path = `/movie.${extension}`, files = new Map<string, Uint8Array>();
    expect(runConvertCliSync(["-size", "2x3", "xc:blue", ...(extension === "png" ? [] : ["xc:green"]), path], files)).toMatchObject({ exitCode: 0, stderr: "" });

    const args = ["-format", extension === "png" ? "%N" : "%N|%p|%s|%n", ...(extension === "png" ? [path] : suffixes.map(suffix => path + suffix))];

    const result = runIdentifyCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: extension === "png" ? "1\n" : expected, stderr: "" });
});
