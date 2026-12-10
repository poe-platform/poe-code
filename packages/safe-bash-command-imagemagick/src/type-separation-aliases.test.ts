import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
    it.each([
        { type: "ColorSeparation", control: ["-colorspace", "CMYK", "-alpha", "off"] },
        { type: "ColorSeparationAlpha", control: ["-colorspace", "CMYK", "-alpha", "on"] },
        { type: "ColorSeparationMatte", control: ["-colorspace", "CMYK", "-alpha", "on"] },
        { type: "TrueColorMatte", control: ["-type", "TrueColorAlpha"] },
        { type: "GrayscaleMatte", control: ["-type", "GrayscaleAlpha"] },
        { type: "PaletteMatte", control: ["-type", "PaletteAlpha"] },
        { type: "PaletteBilevelMatte", control: ["-type", "PaletteBilevelAlpha"] },
        { type: "Optimize", control: [] },
    ])(`${mode}: $type matches native conversion semantics`, async ({ type, control }) => {
        for (const color of ["#5078a0", "#5078a080", "gray"]) {
            for (const output of ["info", ...(type.startsWith("ColorSeparation") ? ["jpeg", "tiff"] : ["rgba"])]) {
                const results: Uint8Array[] = [];
                for (const operation of [["-type", type.toLowerCase()], control]) {
                    const fs = createMemoryFuseFileSystem();
                    onTestFinished(() => fs.destroy());
                    const files = new Map<string, Uint8Array>();
                    const argv = [`xc:${color}`, ...operation, "-depth", "8", "-format", "%[type]|%[colorspace]|%[pixel:p{0,0}]", `${output}:/out`];
                    const argumentValues = createCommandArguments(argv);
                    let stderr = "";
                    const result = mode === "command" ? await createMagickCommand().execute({
                        command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs:fs,
                        signal: new AbortController().signal, stdin: (async function* () {})(),
                        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
                    }) : mode === "sync" ? runMagickCliSync(argv, files)
                        : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
                    expect("stderr" in result ? result.stderr : stderr).toBe("");
                    expect(result.exitCode).toBe(0);
                    results.push(mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out") : files.get("/out")!);
                }
                expect(Buffer.from(results[0]!).toString("hex")).toBe(Buffer.from(results[1]!).toString("hex"));
            }
        }
    });
}

it("Optimize clears a forced grayscale type and preserves CMYK samples", async () => {
    for (const argv of [
        ["xc:black", "-type", "Grayscale", "-type", "Optimize"],
        ["xc:#5078a080", "-type", "ColorSeparationAlpha", "-type", "Optimize"],
    ]) {
        const result = await runMagickCli([...argv, "-format", "%[type]|%[colorspace]|%[pixel:p{0,0}]", "info:"], new Map());
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe(argv[0] === "xc:black" ? "Bilevel|Gray|gray(0)" : "ColorSeparationAlpha|CMYK|cmyka(127.5,63.75,0,95,0.501961)");
    }
});

it("ColorSeparation retains disabled alpha samples for reactivation", async () => {
    const result = await runMagickCli(["xc:#5078a080", "-type", "ColorSeparation", "-alpha", "activate", "-format", "%[type]|%[pixel:p{0,0}]", "info:"], new Map());
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("ColorSeparationAlpha|cmyka(127.5,63.75,0,95,0.501961)");
});
