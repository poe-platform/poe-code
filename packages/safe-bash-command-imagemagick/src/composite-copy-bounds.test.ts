import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-31 Q16-HDRI, raw RGBA8 output.
for (const mode of ["command", "buffered", "retained", "sync"] as const) {
    for (const subcommand of [false, true])
    it.each([
        { options: ["-gravity", "center"], hex: "204060802040608020406080aabbcc40aabbcc4020406080204060802040608020406080" },
        { options: ["-geometry", "+1+0"], hex: "20406080aabbcc40aabbcc40204060802040608020406080204060802040608020406080" }
    ])(`${mode}, composite subcommand=${subcommand}: $options preserves pixels outside Copy`, async ({ options, hex }) => {
        const files = new Map<string, Uint8Array>();
        for (const [path, width, height, pixel] of [
            ["/base.pam", 3, 3, [32, 64, 96, 128]],
            ["/overlay.pam", 2, 1, [170, 187, 204, 64]]
        ] as const) files.set(path, Buffer.concat([
            Buffer.from(`P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`),
            Buffer.from(Array.from({ length: width * height }, () => [...pixel]).flat())
        ]));
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const base = ["/base.pam"];
        const overlay = ["/overlay.pam"];
        const argv = subcommand
            ? ["composite", ...overlay, ...base, ...options, "-compose", "Copy", "-depth", "8", "rgba:/out"]
            : [...base, ...overlay, ...options, "-compose", "Copy", "-composite", "-depth", "8", "rgba:/out"];
        const args = createCommandArguments(argv);
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs:fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write() {} }
        }) : mode === "sync" ? runMagickCliSync(argv, files)
            : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(0);
        const output = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out") : files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
}
