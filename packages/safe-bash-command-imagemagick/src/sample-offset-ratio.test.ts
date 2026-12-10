import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

// Complete raw RGB output from native ImageMagick 7.1.2-35 Q16-HDRI.
for (const mode of ["command", "retained", "buffered", "sync"] as const) {
    it.each([
        { offset: "75:25", expected: [1, 5, 25, 29] },
        { offset: "50:1", expected: [2, 6, 26, 30] },
        { offset: "0", expected: [1, 4, 17, 20] },
        { offset: "75x25", expected: [3, 7, 27, 31] },
    ])(`${mode} samples with offset $offset`, async ({ offset, expected }) => {
        const input = Uint8Array.from({ length: 48 * 3 }, (_, index) => Math.floor(index / 3) + 1);
        const files = new Map([["/in.rgb", input]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.rgb", input);
        const args = ["-size", "8x6", "-depth", "8", "rgb:/in.rgb", "-define", `sample:offset=${offset}`, "-sample", "2x2!", "-depth", "8", "rgb:/out.rgb"];
        let stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: filesystem,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        }) : mode === "sync" ? runConvertCliSync(args, files)
            : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect("stderr" in result ? result.stderr : stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = mode === "command" || mode === "retained" ? await readFuseFile(filesystem, "/out.rgb") : files.get("/out.rgb")!;
        expect([...output]).toEqual(expected.flatMap(value => [value, value, value]));
    });
}
