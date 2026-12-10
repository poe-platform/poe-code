import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

for (const route of ["sync", "buffered", "retained"] as const) {
    for (const mode of ["Multiply", "Screen", "SoftLight", "LinearBurn", "DstOver", "Over", "CopyAlpha", "CopyOpacity", "ChangeMask"]) {
        for (const alpha of ["none", "source", "destination"] as const) {
            it(`${route}: ${mode} preserves destination channels with ${alpha} alpha`, async () => {
                const args = ["xc:red", ...(alpha === "destination" ? ["-alpha", "set"] : []),
                    "(", "xc:blue", ...(alpha === "source" ? ["-alpha", "set"] : []), ")",
                    "-compose", mode, "-composite", "-format", "%[channels]", "info:"];
                const fixtureFs1 = createMemoryFuseFileSystem();
                onTestFinished(() => fixtureFs1.destroy());
                const result = route === "sync" ? runMagickCliSync(args, new Map())
                    : await runMagickCli(args, route === "retained" ? { filesystem: (fixtureFs1), cwd: "/" } : new Map());
                expect(result.exitCode, result.stderr).toBe(0);
                expect(result.stdout).toBe(alpha === "destination" || ["CopyAlpha", "CopyOpacity", "ChangeMask"].includes(mode)
                    ? "srgba 4.0" : "srgb  3.0");
            });
        }
    }

    // ImageMagick 7 Q16-HDRI reference values for opaque RGB multiplied by Gray.
    it.each([
        { args: ["-format", "%[channels]|%[fx:mean]|%[mean]|%[fx:maxima]|%[fx:standard_deviation]", "info:"], expected: "srgb  3.0|0.2|13107|0.3|0" },
        { args: ["-separate", "-format", "%[fx:mean]\\n", "info:"], expected: "0.1\n0.2\n0.3\n" },
        { args: ["-scale", "1x1!", "-depth", "8", "txt:"], expected: "# ImageMagick pixel enumeration: 1,1,0,255,srgb\n0,0: (26,51,77)  #1A334D  srgb(26,51,77)\n" },
        { args: ["-colorspace", "Gray", "-format", "%[channels]|%[fx:mean]", "info:"], expected: "gray  1.0|0.185953" },
        { args: ["-auto-level", "-format", "%[fx:minima]|%[fx:maxima]", "info:"], expected: "0|1" },
    ])(`${route}: opaque composite followed by $args`, async ({ args, expected }) => {
        const argv = ["-size", "2x1", "xc:rgb(20%,40%,60%)", "xc:gray(50%)", "-compose", "Multiply", "-composite", ...args];
        const fixtureFs2 = createMemoryFuseFileSystem();
        onTestFinished(() => fixtureFs2.destroy());
        const result = route === "sync" ? runMagickCliSync(argv, new Map())
            : await runMagickCli(argv, route === "retained" ? { filesystem: (fixtureFs2), cwd: "/" } : new Map());
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdout).toBe(expected);
    });
}
