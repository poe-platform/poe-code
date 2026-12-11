import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const input = Buffer.concat([Buffer.from("P6\n2 1\n255\n"), Buffer.from("0a141e5a6e82", "hex")]);

// ImageMagick 7.1.2-35 Q16-HDRI references for this two-pixel input.

it.each([
    [[], "3x3+64+1", "14202b506275"],
    [[], "1x1+64+1", "0a141e5a6e82"],
    [[], "%[fx:w+1]x3+64+1", "14202b506275"],
    [[], "%[fx:w-1]x1+64+1", "0a141e5a6e82"],
    [["-set", "option:geom", "3x3+64+1"], "%[option:geom]", "14202b506275"],
    [["-set", "option:geom", "1x1+64+1"], "%[option:geom]", "0a141e5a6e82"],
    [["-set", "geom", "3x3+64+1"], "%[geom]", "14202b506275"],
] as const)(`expands bilateral blur geometry (sync): %j %s`, async (settings, geometry, expected) => {
    const files = new Map([["/in.ppm", input]]);

    const argv = ["/in.ppm", ...settings, "-bilateral-blur", geometry, "-depth", "8", "rgb:/out.rgb"];

    const result = runMagickCliSync(argv, files);
    const diagnostic = result.stderr;
    expect(result.exitCode).toBe(0);
    expect(diagnostic).toBe("");
    const bytes = files.get("/out.rgb")!;
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});
