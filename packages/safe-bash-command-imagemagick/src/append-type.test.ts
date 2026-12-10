import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

const first = ["(", "-size", "2x1", "xc:#173e5970", "-colorspace", "sRGB"];
const second = ["(", "-size", "1x2", "xc:#b56829cf", "-colorspace", "sRGB", ")"];

// Native ImageMagick 7.1.2-35 Q16-HDRI applies unscoped type settings at output.
for (const mode of ["command", "retained", "buffered", "sync"] as const)
for (const direction of ["-append", "+append"])
it.each([
    { name: "grayscale property on first input", format: "%[type] %r %k", args: [...first, "-set", "type", "Grayscale", ")", ...second], type: "PaletteAlpha DirectClass sRGB Alpha 3" },
    { name: "bilevel property on first input", format: "%[type] %r %k", args: [...first, "-set", "type", "Bilevel", ")", ...second], type: "PaletteAlpha DirectClass sRGB Alpha 3" },
    { name: "scoped grayscale", args: [...first, "-type", "Grayscale", ")", ...second], type: "Grayscale" },
    { name: "global grayscale", args: [...first, ")", ...second, "-type", "Grayscale"], type: "Grayscale" },
    { name: "single grayscale", args: [...first, "-type", "Grayscale", ")"], type: "Grayscale" },
    { name: "grayscale on second input", args: [...first, ")", ...second.slice(0, -1), "-type", "Grayscale", ")"], type: "Grayscale" },
    { name: "scoped grayscale on second input", args: ["-respect-parentheses", ...first, ")", ...second.slice(0, -1), "-type", "Grayscale", ")"], type: "PaletteAlpha" },
    { name: "scoped grayscale alpha", args: [...first, "-type", "GrayscaleAlpha", ")", ...second], type: "GrayscaleAlpha" },
    { name: "reset scoped grayscale", args: [...first, "-type", "Grayscale", "-type", "TrueColorAlpha", ")", ...second], type: "PaletteAlpha" },
    { name: "no explicit type", args: [...first, ")", ...second], type: "PaletteAlpha" },
])(`${mode} ${direction}: $name`, async ({ args, type, format = "%[type]" }) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map<string, Uint8Array>();
    const previous = new TextEncoder().encode("KEEP");
    await writeFuseFile(fs, "/out", previous);
    files.set("/out", previous);
    const argv = [...args, direction, "-format", format, "info:/out"];
    const argumentValues = createCommandArguments(argv);
    let stderr = "";
    const result = mode === "command" ? await createMagickCommand().execute({
        command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs:fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    }) : mode === "sync" ? runMagickCliSync(argv, files)
        : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode).toBe(0);
    expect("stderr" in result ? result.stderr : stderr).toBe("");
    const bytes = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out") : files.get("/out")!;
    expect(new TextDecoder().decode(bytes)).toBe(type);
});
