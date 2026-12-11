import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: adjacent floatmap records are separate scenes.
for (const fixture of [
    { format: "pfm", first: "50660a3220310a312e300a3e0000003f000000", second: "50660a3120310a312e300a3f400000", secondSize: "1x1" },
    { format: "phm", first: "50680a3220310a312e300a30003800", second: "50680a3220310a312e300a30003800", secondSize: "2x1" }
])

    for (const sequence of [false, true]) for (const identify of [false, true]) {
        it(`reads ${fixture.format} scenes (sync, sequence=${sequence}, identify=${identify})`, async () => {
            const bytes = Buffer.from(fixture.first + (sequence ? fixture.second : ""), "hex");
            const path = `/in.${fixture.format}`;

            const args = identify ? ["identify", "-format", "%s/%n:%wx%h;", path] : [path, "-format", "%s/%n:%wx%h;", "info:"];
            const files = new Map([[path, bytes]]);

            const result = runMagickCliSync(args, files);
            expect(result.stderr).toBe("");
            expect(result.exitCode).toBe(0);
            expect(result.stdout).toBe(sequence ? `0/2:2x1;1/2:${fixture.secondSize};` : "0/1:2x1;");
        });
    }
