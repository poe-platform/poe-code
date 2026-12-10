import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

const first = ["-page", "+2+1", "/red.png"];
const layers = ["(", ...first, ")", "(", "-page", "+5+4", "/green.png", ")"];
// Native ImageMagick 7.1.2-35: zero page dimensions are distinct from an implicit image-sized page.
const cases = [
    { name: "single coalesced layer", args: [...first, "-coalesce"], expected: "6x4 6x4+0+0;" },
    { name: "multiple coalesced layers", args: [...layers, "-coalesce"], expected: "6x4 6x4+0+0;6x4 6x4+0+0;" },
    { name: "single merged layer", args: [...first, "-layers", "merge"], expected: "4x3 6x4+2+1;" },
    { name: "multiple merged layers", args: [...layers, "-layers", "merge"], expected: "9x8 11x9+2+1;" },
    { name: "negative coalesce offsets", args: ["-page", "-2-1", "/red.png", "-coalesce"], expected: "4x3 4x3+0+0;" },
    { name: "negative merge offsets", args: ["-page", "-2-1", "/red.png", "-layers", "merge"], expected: "4x3 4x3-2-1;" },
    { name: "explicit canvas", args: ["-page", "8x7+2+1", "/red.png", "-coalesce"], expected: "8x7 8x7+0+0;" },
    { name: "mosaic", args: [...first, "-layers", "mosaic"], expected: "6x4 6x4+0+0;" },
    { name: "subsequent read", args: [...first, "-page", "+5+4", "/green.png"], expected: "4x3 0x0+5+4;6x5 6x5+5+4;" },
    { name: "inherited read setting", args: [...first, "/green.png"], expected: "4x3 0x0+2+1;6x5 6x5+2+1;" },
    { name: "read after delete", args: [...first, "+delete", "/green.png"], expected: "6x5 6x5+2+1;" },
    { name: "inherited setting in a group", args: [...first, "(", "/green.png", ")"], expected: "4x3 0x0+2+1;6x5 6x5+2+1;" },
    { name: "fresh setting after delete", args: [...first, "+delete", "-page", "+5+4", "/green.png"], expected: "6x5 0x0+5+4;" },
    { name: "register read", args: [...first, "-write", "mpr:a", "mpr:a"], expected: "4x3 0x0+2+1;4x3 4x3+2+1;" },
    { name: "literal operands", args: [...first, "--", "/green.png"], expected: "4x3 0x0+2+1;6x5 6x5+2+1;" },
    { name: "partially explicit page", args: ["-page", "0x8+2+1", "/red.png", "/green.png"], expected: "4x3 0x8+2+1;6x5 6x8+2+1;" },
];

for (const mode of ["buffered", "sync", "retained", "command"] as const) {
    it.each(cases)(`${mode}: $name`, async ({ args, expected }) => {
        const files = new Map<string, Uint8Array>();
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [name, width, height, background] of [["red", 4, 3, "red"], ["green", 6, 5, "lime"]] as const) {
            const bytes = await sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
            files.set(`/${name}.png`, bytes);
            await writeFuseFile(fs, `/${name}.png`, bytes);
        }
        const argv = ["-format", "%wx%h %g;", ...args, "info:"];
        let stdout = "", stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(argv).args, cwd: "/", env: {}, fs:fs,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        }) : mode === "sync" ? runMagickCliSync(argv, files)
            : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect({ ...result, stdout: "stdout" in result ? result.stdout : stdout, stderr: "stderr" in result ? result.stderr : stderr })
            .toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    });
}

for (const montage of [false, true]) for (const merge of montage ? [false, true] : [false]) {
it.each([false, true])(`preserves all shifted pixels and fills the enlarged canvas (montage=${montage}, merge=${merge}, retained=%s)`, async retained => {
    const input = await sharp({ create: { width: 4, height: 3, channels: 3, background: "red" } }).png().toBuffer();
    const files = new Map<string, Uint8Array>([["/red.png", input]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/red.png", input);
    expect(await runMagickCli([...(montage ? ["montage"] : []), ...first, "-background", montage ? "white" : "blue", ...(merge ? ["-layers", "merge"] : []), "-coalesce", ...(montage ? ["-geometry", "+0+0", "-tile", "1x1"] : []), "/out.png"], retained ? { filesystem:filesystem, cwd: "/" } : files))
        .toMatchObject({ exitCode: 0, stderr: "" });
    const output = decodeImage(retained ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!);
    expect([output.width, output.height]).toEqual([6, 4]);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 6; x++) {
        const offset = (y * 6 + x) * 4;
        expect([...output.data.subarray(offset, offset + 4)]).toEqual(x >= 2 && y >= 1 ? [255, 0, 0, 255] : montage ? [255, 255, 255, 255] : [0, 0, 255, 255]);
    }
});
}
