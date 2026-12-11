import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

    it.each([
        { options: [], exitCode: 0, quiet: false },
        { options: ["-regard-warnings"], exitCode: 1, quiet: false },
        { options: ["-regard-warnings", "-quiet"], exitCode: 1, quiet: true },
        { options: ["-regard-warnings", "+regard-warnings"], exitCode: 0, quiet: false }
    ])(`sync: unknown format property $options`, async ({ options, exitCode, quiet }) => {

        const args = [...options, "xc:red", "-format", "A%[unknown-property]B", "info:"];

        const result = runMagickCliSync(args, new Map());
        expect(result).toEqual({ exitCode, stdout: "AB", stderr: quiet ? "" : "magick: unknown image property '%[unknown-property]'\n" });
    });

for (const retained of [false, true]) {
    it(`keeps non-overlapping crop warnings successful (retained=${retained})`, async () => {
        const fixtureFs1 = createMemoryFuseFileSystem();
        onTestFinished(() => fixtureFs1.destroy());
        const result = await runMagickCli(["-regard-warnings", "-size", "2x1", "xc:red", "-crop", "1x1+8+8", "-depth", "8", "rgb:-"],
            retained ? { filesystem: (fixtureFs1), cwd: "/" } : new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("magick: geometry does not contain image '1x1+8+8'\n");
        expect(result.stdoutBytes).toEqual(new Uint8Array([255, 255, 255]));
    });
}
