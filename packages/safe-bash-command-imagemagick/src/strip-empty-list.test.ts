import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI rejects empty lists at -strip, before later inputs.
for (const mode of ["command", "buffered", "retained", "sync"] as const) {
    it.each(["before input", "after delete", "empty group", "after input"])(`requires an image at strip (%s, ${mode})`, async placement => {
        const images = ["xc:red"];
        const args = placement === "before input" ? ["-strip", ...images]
            : placement === "after delete" ? ["xc:red", "-delete", "0", "-strip", "xc:red"]
            : placement === "empty group" ? ["xc:red", "(", "-strip", "xc:red", ")", "+append"]
            : [...images, "-strip"];
        args.push("-format", "%wx%h", "info:");
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const files = new Map<string, Uint8Array>();
        const stdout: Uint8Array[] = [];
        let stderr = "";
        const argumentValues = createCommandArguments(args);
        let exitCode: number;
        if (mode === "command") {
            const result = await createMagickCommand().execute({
                command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
                stdin: (async function* () {})(), signal: new AbortController().signal,
                stdout: { async write(bytes) { stdout.push(bytes); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            });
            exitCode = result.exitCode;
        } else {
            const result = mode === "sync" ? runMagickCliSync(args, files)
                : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
            exitCode = result.exitCode;
            stderr = result.stderr;
            stdout.push(result.stdoutBytes ?? new TextEncoder().encode(result.stdout));
        }
        const empty = placement !== "after input";
        expect.soft(exitCode).toBe(empty ? 1 : 0);
        expect.soft(stderr).toBe(empty ? "magick: no images found for operation '-strip'\n" : "");
        expect(Buffer.concat(stdout).toString()).toBe(empty ? "" : "1x1");
    });
}
