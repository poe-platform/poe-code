import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";
import fixtures from "./hald-native-colorspaces-fixtures.json" with { type: "json" };

// Native ImageMagick 7.1.2-31 Q16-HDRI: magick hald:2 -colorspace SPACE miff:cube.miff.
// Each reader receives the identical native MIFF, independently of our Hald generator.

for (const fixture of fixtures)
for (const output of ["rgba", "channels", "info"] as const)
it(`sync: native ${fixture.space} Hald ${output}`, async () => {
    const files = new Map([["/cube.miff", Buffer.from(fixture.miff, "base64")]]);

    const tail = output === "info" ? ["-format", "%[pixel:p{0,0}]", "info:/out"]
        : [...(output === "channels" ? ["-channel", "RGB", "-separate"] : []), "-endian", "MSB", "-depth", "16", `${output === "rgba" ? "rgba" : "gray"}:/out`];
    const args = ["xc:#4287ba83", "miff:/cube.miff", "-hald-clut", ...tail];
    {
        expect(runMagickCliSync(args, files))
            .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    }
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString(output === "info" ? "utf8" : "hex")).toBe(fixture[output]);
});
