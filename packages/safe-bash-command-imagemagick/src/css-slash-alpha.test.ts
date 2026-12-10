import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// CSS slash alpha must agree with the existing comma syntax in every execution path.
for (const mode of ["command", "buffered", "retained", "sync"] as const) {
    it.each([
        ...["rgb(10 20 30 / 50%)", "rgba(10 20 30 / 50%)", "rgb(10 20 30/0.5)", "srgb(10 20 30 / 50%)", "srgba(10 20 30 / 50%)", "rgba(10,20,30,0.5)"].map(color => ({
            args: [`xc:${color}`], expected: "srgba(10,20,30,0.5)|srgba 4.0"
        })),
        { args: ["xc:rgb(10 20 30 / 100%)"], expected: "srgba(10,20,30,1)|srgba 4.0" },
        { args: ["xc:rgb(10 20 30)"], expected: "srgb(10,20,30)|srgb  3.0" },
        ...["rgb(255 0 0 / 50%)", "rgba(255 0 0 / 50%)", "rgba(255,0,0,0.5)"].map(color => ({
            args: ["-size", "2x1", "xc:white", "-fill", color, "-draw", "point 0,0"],
            expected: "srgba(255,128,128,1)|srgba 4.0"
        }))
    ])(`${mode}: $args`, async ({ args, expected }) => {
        const argv = [...args, "-format", "%[pixel:p{0,0}]|%[channels]", "info:"];
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map<string, Uint8Array>();
        const argumentValues = createCommandArguments(argv);
        let stdout = "", stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }) : mode === "sync" ? runMagickCliSync(argv, files)
            : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect({ stdout, stderr, ...result }).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    });
}
