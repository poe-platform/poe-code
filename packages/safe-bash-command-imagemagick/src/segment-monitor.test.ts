import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

    it.each([
        { before: [], after: [], progress: false },
        { before: ["-monitor"], after: [], progress: true },
        { before: ["-monitor", "+monitor"], after: [], progress: false },
        { before: ["+monitor", "-monitor", "-regard-warnings"], after: [], progress: true },
        { before: ["-monitor"], after: ["+monitor"], progress: true },
        { before: [], after: ["-monitor"], progress: false }
    ])(`sync: segment monitoring before=$before after=$after`, async ({ before, after, progress }) => {

        const args = ["-size", "32x32", "xc:red", "xc:lime", "xc:blue", "+append",
            ...before, "-segment", "1x1", ...after, "-format", "COLORS=%k", "info:"];

        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("COLORS=3");
        if (progress) {
            expect(result.stderr).toContain("segment image[");
            expect(result.stderr).toContain("100% complete");
        } else expect(result.stderr).toBe("");
    });

for (const retained of [false, true]) {
    it(`preserves segment failures with monitoring (retained=${retained})`, async () => {
        const fixtureFs1 = createMemoryFuseFileSystem();
        onTestFinished(() => fixtureFs1.destroy());
        const input = () => retained ? { filesystem: (fixtureFs1), cwd: "/" } : new Map<string, Uint8Array>();
        const args = ["xc:red", "-segment", "invalid", "info:"];
        const baseline = await runMagickCli(args, input());
        expect(baseline.exitCode).not.toBe(0);
        expect(await runMagickCli(["-monitor", ...args], input())).toEqual(baseline);
    });
}
