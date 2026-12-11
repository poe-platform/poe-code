import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

    it.each([
        { options: [], progress: false },
        { options: ["-monitor"], progress: true },
        { options: ["+monitor"], progress: false },
        { options: ["-monitor", "+monitor"], progress: false },
        { options: ["+monitor", "-monitor", "-regard-warnings"], progress: true }
    ])(`sync: resize monitoring $options`, async ({ options, progress }) => {

        const args = [...options, "-size", "16x16", "xc:red", "-resize", "8x8", "-format", "%wx%h", "info:"];

        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("8x8");
        if (progress) {
            expect(result.stderr).toContain("resize image[red]");
            expect(result.stderr).toContain("100%");
        } else expect(result.stderr).toBe("");
    });

for (const retained of [false, true]) {
    it(`applies monitor switches in operation order (retained=${retained})`, async () => {
        const fixtureFs1 = createMemoryFuseFileSystem();
        onTestFinished(() => fixtureFs1.destroy());
        const result = await runMagickCli([
            "-monitor", "-size", "16x16", "xc:red", "-resize", "8x8",
            "+monitor", "xc:blue", "-resize", "4x4", "-format", "%wx%h ", "info:"
        ], retained ? { filesystem: (fixtureFs1), cwd: "/" } : new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("4x4 4x4 ");
        expect(result.stderr).toContain("resize image[red]");
        expect(result.stderr).not.toContain("resize image[blue]");
    });

    it(`preserves resize failures with monitoring (retained=${retained})`, async () => {
        const fixtureFs2 = createMemoryFuseFileSystem();
        onTestFinished(() => fixtureFs2.destroy());
        const input = () => retained ? { filesystem: (fixtureFs2), cwd: "/" } : new Map<string, Uint8Array>();
        const args = ["xc:red", "-resize", "invalid", "info:"];
        const baseline = await runMagickCli(args, input());
        expect(baseline.exitCode).not.toBe(0);
        expect(await runMagickCli(["-monitor", ...args], input())).toEqual(baseline);
    });
}
