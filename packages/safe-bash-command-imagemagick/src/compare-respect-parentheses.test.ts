import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runCompareCli, runCompareCliSync } from "./index.js";

// Native ImageMagick 7.1.2 reference results: channel selection remains global,
// while -respect-parentheses restores image settings at the closing parenthesis.

    for (const option of ["-respect-parentheses", "+respect-parentheses"]) {
        for (const scopedSize of [false, true]) {
            it(`${option} ${scopedSize ? "scopes image size" : "accepts grouped channel selection"} (sync)`, async () => {
                const files = new Map([
                    ["a.ppm", new TextEncoder().encode("P3\n2 1\n255\n40 80 120 160 200 240\n")],
                    ["b.ppm", new TextEncoder().encode("P3\n2 1\n255\n40 80 120 160 199 240\n")]
                ]);

                const args = [option, "-metric", "AE", ...(scopedSize
                    ? ["-format", "%w", "-size", "2x1", "(", "-size", "1x1", "xc:red", ")", "xc:red", "-delete", "0", "xc:red"]
                    : ["(", "-channel", "R", "a.ppm", ")", "b.ppm"]), "null:"];

                const result = runCompareCliSync(args, files);
                expect(result).toEqual({ exitCode: 0, stdout: scopedSize ? option === "-respect-parentheses" ? "2" : "1" : "", stderr: "0 (0)" });
            });
        }
    }

it.each([
    { options: ["-respect-parentheses", "-size", "3x1", "(", "-size", "2x1", "(", "-size", "1x1", "xc:red", ")", ")"], width: "3" },
    { options: ["-respect-parentheses", "-size", "2x1", "(", "-size", "1x1", "xc:red", "+respect-parentheses", ")"], width: "1" },
    { options: ["+respect-parentheses", "-size", "2x1", "(", "-size", "1x1", "xc:red", "-respect-parentheses", ")"], width: "2" }
])("uses the active setting when closing nested or toggled groups: $options", async ({ options, width }) => {
    const args = ["-metric", "AE", "-format", "%w", ...options, "xc:red", "-delete", "0", "xc:red", "null:"];
    const fixtureFs1 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs1.destroy());
    for (const input of [new Map<string, Uint8Array>(), { filesystem: (fixtureFs1), cwd: "/" }]) {
        expect(await runCompareCli(args, input)).toEqual({ exitCode: 0, stdout: width, stderr: "0 (0)" });
    }
});
