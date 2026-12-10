import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI storage class and raw RGBA output.
for (const mode of ["command", "buffered", "retained", "sync"] as const) {
    for (const type of ["PaletteAlpha", "TrueColorAlpha"]) {
        it.each([
            { operation: ["-format", "%r"], output: "info:/out", expected: "DirectClass sRGB Alpha" },
            { operation: ["-colorspace", "sRGB", "-depth", "8"], output: "rgba:/out", expected: "ffffffff00000000ffffffffffffffff00000000" },
            { operation: ["-cycle", "1", "-colorspace", "sRGB", "-depth", "8"], output: "rgba:/out", expected: "000000ffffffffff000000ff000000ffffffffff" }
        ])(`${mode}: ${type} auto-threshold $operation`, async ({ operation, output, expected }) => {
            const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/out", files.get("/out")!);
            const argv = ["xc:#a1256650", "xc:#174476f0", "xc:#7bc8b012", "xc:#e5649633", "xc:#1243ac99",
                "+append", "-type", type, "-auto-threshold", "Otsu", ...operation, output];
            const argumentValues = createCommandArguments(argv);
            let stderr = "";
            const result = mode === "command" ? await createMagickCommand().execute({
                command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs:fs,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write() {} },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            }) : mode === "sync" ? runConvertCliSync(argv, files)
                : await runConvertCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
            if ("stderr" in result && typeof result.stderr === "string") stderr = result.stderr;
            expect(result.exitCode, stderr).toBe(0);
            expect(stderr).toBe("");
            const bytes = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out") : files.get("/out")!;
            expect(output.startsWith("info:") ? new TextDecoder().decode(bytes) : Buffer.from(bytes).toString("hex")).toBe(expected);
        });
    }
}
