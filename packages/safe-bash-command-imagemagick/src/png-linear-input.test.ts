import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// libpng palette-4-linear-tRNS.png, SHA256 ee2d0bd72ff9603e15f5f859ab2a772b4a147d20ab4287d1bc1858f19882e8a2.
// Original copyright and license are retained in the PNG text chunks.
const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAABBAMAAAAlVzNsAAAABGdBTUEAAYagMeiWXwAAACBjSFJNAAB6JgAAgIQAAPoAAACA6AAAdTAAAOpgAAA6mAAAF3CculE8AAAAMFBMVEX///+Hh/84OP8MDP//h4eHWoc4OIcMHof/ODiHODg4ODgMODj/DAyHHgw4OAwMWgwSZ9j5AAAAD3RSTlP/8ubZ2cm5qbOfjHmMdmCe5voLAAAALHRFWHRDb3B5cmlnaHQAqSAyMDEzLDIwMTUgSm9obiBDdW5uaW5naGFtIEJvd2xlcn10c/4AAAB0aVRYdExpY2Vuc2luZwABAGVuAAAI1y2MTQ6DIBCFr/LiARy7bZd4EYSXSiIMgbELT68JXX8/K2MK3hhhCtuJem5HCoiafSqobHCN3tKPcJqzlo6Hs3Ricm7Ba16mD3az2t8i4e+Goc7avjKOYygXm8rTyA0zMiqC2JitJgAAAAxJREFUCNdjZFSCAAAD0gDxyWyIzwAAAABJRU5ErkJggg==", "base64");

for (const mode of ["command", "buffered", "sync"] as const) {
    it(`${mode}: interprets linear palette PNG samples before conversion and alpha removal`, async () => {
        const files = new Map<string, Uint8Array>([["/input.png", input]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input.png", input);
        const run = async (argv: string[]) => {
            if (mode === "sync") return runMagickCliSync(argv, files);
            if (mode === "buffered") return runMagickCli(argv, files);
            const args = createCommandArguments(argv);
            let stdout = "", stderr = "";
            const result = await createMagickCommand().execute({
                command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs:fs,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            });
            return { ...result, stdout, stderr };
        };
        const metadata = await run(["/input.png", "-format", "%wx%h|%z|%[colorspace]|%[gamma]|%[type]|%k", "info:"]);
        expect(metadata).toMatchObject({ exitCode: 0, stderr: "" });
        expect.soft(metadata.stdout.trimEnd()).toBe("16x1|4|RGB|1|PaletteAlpha|16");
        for (const ping of [[], ["-ping"]]) {
            expect(await run(["identify", ...ping, "-format", "%[colorspace]|%[gamma]", "/input.png"]))
                .toMatchObject({ exitCode: 0, stderr: "", stdout: "RGB|1" });
        }
        const options = ["-colorspace", "sRGB", "-background", "#808080", "-alpha", "remove", "-alpha", "off"];
        expect(await run(["/input.png", ...options, "/out.png"])).toMatchObject({ exitCode: 0, stderr: "" });
        expect(await run(["/input.png", "-set", "colorspace", "RGB", ...options, "/control.png"])).toMatchObject({ exitCode: 0, stderr: "" });
        const output = mode === "command" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
        const control = mode === "command" ? await readFuseFile(fs, "/control.png") : files.get("/control.png")!;
        const pixels = decodeImage(output).data;
        expect(pixels).toEqual(decodeImage(control).data);
        // Native ImageMagick selected pixels after sRGB conversion and compositing.
        for (const [x, expected] of [[1, [189, 189, 249, 255]], [5, [179, 153, 179, 255]], [10, [129, 129, 129, 255]], [15, [61, 160, 61, 255]]] as const) {
            expect([...pixels.slice(x * 4, x * 4 + 4)]).toEqual(expected);
        }
        expect(readImageMetadata(output).gamma).toBe(0.45455);
    });
}
