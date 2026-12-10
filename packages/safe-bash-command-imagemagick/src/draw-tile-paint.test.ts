import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

for (const mode of ["command", "retained", "buffered", "sync"] as const) {
    for (const method of ["reset", "replace", "floodfill", "filltoborder"] as const) {
        it(`${mode}: tile color ${method} repeats the tile over the selected region`, async () => {
            const red = [255, 0, 0, 255], black = [0, 0, 0, 255];
            const tile = [[20, 40, 60, 255], [80, 100, 120, 128], [140, 160, 180, 255], [200, 220, 240, 255]];
            const encode = (width: number, height: number, pixels: number[][]) => encodeImage({ width, height,
                data: Uint8Array.from(pixels.flat()), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true
            }, { format: "png" }).data;
            const original = Array.from({ length: 21 }, (_, i) => i % 7 === 3 ? black : red);
            const files = new Map([["in.png", encode(7, 3, original)], ["tile.png", encode(2, 2, tile)]]);
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            for (const [name, data] of files) await writeFuseFile(fs, `/${name}`, data);
            const argv = ["in.png", "-tile", "tile.png", "-bordercolor", "black", "-draw", `color 0,0 ${method}`, "PNG32:out.png"];
            const args = createCommandArguments(argv);
            let stderr = "";
            const result = mode === "command" ? await createMagickCommand().execute({
                command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs:fs,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            }) : mode === "sync" ? runConvertCliSync(argv, files)
                : await runConvertCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
            expect(result.exitCode, JSON.stringify(result) + stderr).toBe(0);
            const output = mode === "retained" || mode === "command" ? await readFuseFile(fs, "/out.png") : files.get("out.png")!;
            expect([...decodeImage(output).data]).toEqual(original.flatMap((pixel, i) => {
                const x = i % 7, y = Math.floor(i / 7);
                const selected = method === "reset" || (method === "replace" ? x !== 3 : x < 3);
                return selected ? tile[(y % 2) * 2 + x % 2]! : pixel;
            }));
        });
    }
}
