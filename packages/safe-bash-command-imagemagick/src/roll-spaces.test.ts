import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

for (const mode of ["buffered", "retained", "sync", "command"] as const) {
    it.each([
        { geometry: "+1+1", x: 1, y: 1 },
        { geometry: " +1+1 ", x: 1, y: 1 },
        { geometry: "+1 +1", x: 1, y: 1 },
        { geometry: "  +1  +1  ", x: 1, y: 1 },
        { geometry: " -1 -2 ", x: -1, y: -2 },
        { geometry: "5x3+1 +1", x: 1, y: 1 },
    ])(`honors spaces in roll offsets $geometry, ${mode}`, async ({ geometry, x, y }) => {
        const pixels = Array.from({ length: 15 }, (_, i) => (i + 1) * 10);
        const input = await sharp(Uint8Array.from(pixels.flatMap(v => [v, v, v])), { raw: { width: 5, height: 3, channels: 3 } }).png().toBuffer();
        const files = new Map([["input.png", input]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.png", input);
        const args = ["input.png", "-repage", "10x9+2+3", "-roll", geometry, "out.png"];
        let stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: filesystem,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        }) : mode === "sync" ? runConvertCliSync(args, files)
            : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode).toBe(0);
        expect("stderr" in result ? result.stderr : stderr).toBe("");
        const output = decodeImage(mode === "retained" || mode === "command" ? await readFuseFile(filesystem, "/out.png") : files.get("out.png")!);
        expect([output.width, output.height]).toEqual([5, 3]);
        expect(output.virtualCanvas).toEqual({ width: 10, height: 9, x: 2, y: 3 });
        const expected = pixels.map((_, i) => pixels[((Math.floor(i / 5) - y) % 3 + 3) % 3 * 5 + ((i % 5 - x) % 5 + 5) % 5]!);
        expect([...output.data]).toEqual(expected.flatMap(v => [v, v, v, 255]));
    });
}
