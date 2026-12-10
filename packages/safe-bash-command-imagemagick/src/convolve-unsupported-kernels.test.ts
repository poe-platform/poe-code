import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createConvertCommand, createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["magick", "convert", "buffered", "retained", "sync"] as const) {
    for (const operator of [["-convolve"], ["-morphology", "Convolve"], ["-morphology", "Correlate"]]) {
        it.each([
            "bad,nan", "Sobel", "Sobel:90", "Prewitt", "Roberts", "Kirsch", "Compass", "FreiChen",
            "LoG:0x1", "DoG:0,1,2", "Comet:0x1", "Square", "Disk:2", "missing:1",
            "Gaussian:1x1;Sobel", "3x3:1,0,garbage,0,1,0,0,0,1",
        ])(`${mode}: ${operator.join(" ")} rejects %s without replacing output`, async kernel => {
            const original = new TextEncoder().encode("KEEP");
            const files = new Map([["/out.raw", original]]), fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/out.raw", original);
            const argv = ["-size", "5x5", "xc:black", "-fill", "white", "-draw", "point 2,2",
                "-bias", "50%", "-define", "convolve:scale=!", ...operator, kernel, "rgb:/out.raw"];
            const args = createCommandArguments(argv);
            let stderr = "";
            const result = mode === "magick" || mode === "convert" ? { ...await (mode === "magick" ? createMagickCommand() : createConvertCommand()).execute({
                command: mode, args: args.args, argumentValues: args, cwd: "/", env: {}, fs:fs,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write() {} },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            }), stderr } : mode === "sync" ? runMagickCliSync(argv, files)
                : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
            expect(result.exitCode, result.stderr).toBe(1);
            expect(result.stderr).toContain("Invalid convolution kernel");
            const output = mode === "buffered" || mode === "sync" ? files.get("/out.raw")! : await readFuseFile(fs, "/out.raw");
            expect(output).toEqual(original);
        });
    }
}
