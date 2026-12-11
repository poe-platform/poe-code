import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: Gray has only R and optional A samples.

for (const alpha of ["80", "38"])
for (const channel of ["G", "B", "K", "R", "A"]) {
    it(`sync: separates Gray ${channel} with alpha=${alpha}`, async () => {
        const files = new Map([["out", Buffer.from("KEEP")]]);

        const argv = [`xc:#2060b0${alpha}`, "-alpha", "on", "-colorspace", "Gray", "-channel", channel, "-separate", "-depth", "8", "rgba:out"];

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = files.get("out")!;
        const sample = channel === "R" ? "58" : channel === "A" ? alpha : "00";
        expect(Buffer.from(output).toString("hex")).toBe(sample.repeat(3) + "ff");
    });
}
