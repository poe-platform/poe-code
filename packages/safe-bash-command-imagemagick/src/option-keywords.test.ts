import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli } from "./index.js";

const cases = [
    ["-alpha", "Off-If-Opaque"],
    ["-virtual-pixel", "Horizontal-Tile", "-blur", "0x2"],
    ["-virtual-pixel", "Horizontal-Tile-Edge", "-blur", "0x2"],
    ["-statistic", "Standard-Deviation", "3x3"],
    ["-grayscale", "Rec709-Luma"],
    ["-intensity", "Rec-709-Luma", "-colorspace", "Gray"],
    ["-colorspace", "Linear-Gray"],
    ["-type", "True-Color-Alpha"],
    ["-type", "Bi-level"],
    ["-type", "Palette-Alpha"],
    ["-morphology", "Edge-In", "Diamond"],
    ["-morphology", "Top-Hat", "Diamond"],
    ["-morphology", "Hit-and-Miss", "3x3:0,0,0,nan,1,nan,1,1,1"],
    ["-morphology", "Edge-In:2", "Diamond"],
    ["-filter", "Lanczos-Sharp", "-resize", "50%"],
    ["-filter", "Po-int", "-resize", "50%"],
    ["-interpolate", "Nearest-Neighbor", "-fx", "p{i+0.5,j}"],
    ["-function", "Poly-nomial", "2,0"],
    ["-sparse-color", "Bary-centric", "0,0 red 4,3 blue 4,0 lime"],
    ["-units", "Pixels-Per-Inch"],
    ["-units", "Pixels-Per-Centimeter"],
    ["-quantize", "Linear-Gray", "-colors", "2"],
] as const;

for (const mode of ["buffered", "retained", "command"] as const) {
    async function run(options: readonly string[]) {
        const args = ["-size", "5x4", "gradient:#123456-#abcdef", ...options,
            "-format", "%[colorspace]|%[channels]|%[units]\\n", "-write", "info:", "txt:-"];
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        if (mode !== "command") return runConvertCli(args, mode === "buffered" ? new Map() : { filesystem: fs, cwd: "/" });
        let stdout = "", stderr = "";
        const result = await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { write: async value => { stdout += typeof value === "string" ? value : new TextDecoder().decode(value); } },
            stderr: { write: async value => { stderr += typeof value === "string" ? value : new TextDecoder().decode(value); } },
        });
        return { exitCode: result.exitCode, stdout, stderr };
    }

    for (const [option, keyword, ...rest] of cases) {
        it(`${mode}: ${option} ${keyword} accepts hyphens, underscores and mixed case`, async () => {
            const compact = keyword.replaceAll("-", "");
            const expected = await run([option, compact, ...rest]);
            expect(expected.exitCode, expected.stderr).toBe(0);
            expect(expected.stdout).toContain("# ImageMagick pixel enumeration:");
            for (const alias of [keyword.toLowerCase(), keyword.toUpperCase().replaceAll("-", "_")]) {
                const actual = await run([option, alias, ...rest]);
                expect(actual.exitCode, actual.stderr).toBe(0);
                expect(actual.stdout).toBe(expected.stdout);
            }
        });
    }

    it(`${mode}: rejects unknown keywords and preserves signed morphology counts`, async () => {
        for (const options of [["-alpha", "off-if-unknown"], ["-morphology", "Edge-In:-1", "Diamond"]]) {
            const result = await run(options);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain(options[0] === "-alpha" ? "Unsupported alpha mode" : "unsupported morphology iteration count");
        }
    });
}
