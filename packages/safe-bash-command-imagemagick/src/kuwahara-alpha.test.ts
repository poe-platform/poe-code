import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, RGB8 output from the same opaque PPM.

for (const fixture of [
    { operators: ["-kuwahara", "1x1"], hex: "476c7eb45465b45465698e8086976a847667" },
    { operators: ["-alpha", "off", "-kuwahara", "1x1"], hex: "476c7eb45465b45465698e8086976a847667" },
    { operators: ["-alpha", "associate", "-kuwahara", "1x1"], hex: "00".repeat(18) },
    { operators: ["-alpha", "disassociate", "-kuwahara", "1x1"], hex: "ff".repeat(18) },
    { operators: ["-alpha", "deactivate", "-kuwahara", "1x1"], hex: "476c7eb45465b45465698e8086976a847667" },
    { operators: ["-alpha", "discrete", "-kuwahara", "1x1"], hex: "476c7eb45465b45465698e8086976a847667" },
    { operators: ["-alpha", "associate"], hex: "13385d82a7ccf1163b6085aacff4193e6388" },
    { operators: ["-alpha", "off"], hex: "13385d82a7ccf1163b6085aacff4193e6388" },
]) it(`Kuwahara alpha state ${fixture.operators.join(" ")} (sync)`, async () => {
    const input = Buffer.concat([Buffer.from("P6\n3 2\n255\n"), Buffer.from(Array.from({ length: 18 }, (_, i) => (i * 37 + 19) % 256))]);

    const files = new Map([["/in.ppm", input]]);

    const argv = ["/in.ppm", ...fixture.operators, "-depth", "8", `rgb:${"/out.rgb"}`];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const actual = Buffer.from(files.get("/out.rgb")!).toString("hex");
    expect(actual).toBe(fixture.hex);
});
