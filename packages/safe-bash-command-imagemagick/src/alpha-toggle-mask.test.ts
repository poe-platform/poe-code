import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick preserves RGB when toggling alpha, regardless of selection.

for (const selection of ["none", "region", "write-mask"] as const)
for (const mode of ["On", "Set", "Activate", "Deactivate", "Discrete", "Off"])
for (const alpha of ["60", "ff"])
it(`sync: alpha ${mode} preserves RGB under ${selection}, alpha=${alpha}`, async () => {
    const files = new Map<string, Uint8Array>([
        ["/mask.pgm", Buffer.concat([Buffer.from("P5\n3 1\n255\n"), Buffer.from([0, 255, 255])])],
        ["/out", Buffer.from("KEEP")],
    ]);

    const argv = ["-size", "3x1", `xc:#804020${alpha}`,
        ...(selection === "none" ? [] : [`-${selection}`, selection === "region" ? "1x1+1+0" : "/mask.pgm"]),
        "-alpha", mode, ...(selection === "none" ? [] : [`+${selection}`]), "-depth", "8", "rgba:/out"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    const expectedAlpha = ["Deactivate", "Discrete", "Off"].includes(mode) ? "ff" : alpha;
    expect(Buffer.from(output).toString("hex")).toBe(`804020${expectedAlpha}`.repeat(3));
});
