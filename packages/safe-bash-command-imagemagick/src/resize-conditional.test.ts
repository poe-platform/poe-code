import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Native ImageMagick: fit first, then clamp each axis to the original size.
for (const mode of ["command", "retained", "buffered", "sync"] as const) {
    for (const operation of ["-resize", "-thumbnail", "-scale", "-sample"]) {
        it.each([
            ["80x40<", "70x46"],
            ["60x50<", "70x46"],
            ["100x40<", "70x46"],
            ["80x40^>", "70x46"],
            ["50x100^>", "70x46"],
            ["100x100<", "100x66"],
            ["40x40>", "40x26"],
            ["100x40!<", "100x46"],
            ["100x40!>", "70x40"],
            ["80<", "80x53"],
            ["x40<", "70x46"],
            ["80x40", "61x40"],
            ["80x40^", "80x53"],
        ])(`${mode}: ${operation} %s`, async (geometry, expected) => {
            const files = new Map<string, Uint8Array>();
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            const argumentValues = createCommandArguments([
                "-size", "70x46", "xc:red", operation, geometry!, "-format", "%wx%h", "info:/out",
            ]);
            let stderr = "";
            const result = mode === "command" ? await createMagickCommand().execute({
                command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            }) : mode === "sync" ? runMagickCliSync(argumentValues.args, files)
                : await runMagickCli(argumentValues.args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
            if ("stderr" in result && typeof result.stderr === "string") stderr = result.stderr;
            expect(result.exitCode, stderr).toBe(0);
            expect(stderr).toBe("");
            const output = mode === "command" || mode === "retained" ? await readFuseFile(filesystem, "/out") : files.get("/out")!;
            expect(new TextDecoder().decode(output)).toBe(expected);
        });
    }
}
