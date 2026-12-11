import { expect, it } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

    it.each([
        { type: "ColorSeparation", control: ["-colorspace", "CMYK", "-alpha", "off"] },
        { type: "ColorSeparationAlpha", control: ["-colorspace", "CMYK", "-alpha", "on"] },
        { type: "ColorSeparationMatte", control: ["-colorspace", "CMYK", "-alpha", "on"] },
        { type: "TrueColorMatte", control: ["-type", "TrueColorAlpha"] },
        { type: "GrayscaleMatte", control: ["-type", "GrayscaleAlpha"] },
        { type: "PaletteMatte", control: ["-type", "PaletteAlpha"] },
        { type: "PaletteBilevelMatte", control: ["-type", "PaletteBilevelAlpha"] },
        { type: "Optimize", control: [] },
    ])(`sync: $type matches native conversion semantics`, async ({ type, control }) => {
        for (const color of ["#5078a0", "#5078a080", "gray"]) {
            for (const output of ["info", ...(type.startsWith("ColorSeparation") ? ["jpeg", "tiff"] : ["rgba"])]) {
                const results: Uint8Array[] = [];
                for (const operation of [["-type", type.toLowerCase()], control]) {

                    const files = new Map<string, Uint8Array>();
                    const argv = [`xc:${color}`, ...operation, "-depth", "8", "-format", "%[type]|%[colorspace]|%[pixel:p{0,0}]", `${output}:/out`];

                    const result = runMagickCliSync(argv, files);
                    expect(result.stderr).toBe("");
                    expect(result.exitCode).toBe(0);
                    results.push(files.get("/out")!);
                }
                expect(Buffer.from(results[0]!).toString("hex")).toBe(Buffer.from(results[1]!).toString("hex"));
            }
        }
    });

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
