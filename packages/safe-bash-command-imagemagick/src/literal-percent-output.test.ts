import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCli, runConvertCliSync } from "./index.js";

for (const write of [false, true])
for (const [pattern, names, single = false, split = false] of [
    ["frame%%d.gif", ["frame%d.gif"]],
    ["frame%%.gif", ["frame%.gif"]],
    ["frame%%%%d.gif", ["frame%%d.gif"]],
    ["frame%%.png", ["frame%.png"], true],
    ["frame%%d.png", ["frame%d.png"], true],
    ["frame%%.png", ["frame%.png"]],
    ["frame%%d.png", ["frame%d.png"]],
    ["frame%%.png", ["frame%.png"], false, true],
    ["frame%%d.png", ["frame%d.png"], false, true],
    ["frame%%%%d.png", ["frame%%d.png"], false, true],
    ["frame%%-%02d.png", ["frame%-00.png", "frame%-01.png"], false, true],
    ["frame.png", ["frame-0.png", "frame-1.png"], false, true],
    ["frame%%%02d.gif", ["frame%00.gif"]],
    ["frame%02d.gif", ["frame00.gif", "frame01.gif"]],
] as const)
it(`expands percent destinations: sync, write=${write}, split=${split}, single=${single}, ${pattern}`, async () => {

    const files = new Map<string, Uint8Array>();
    const output = pattern;
    const args = ["-size", "1x1", "xc:red", ...(single ? [] : ["xc:blue"]), ...(split ? ["+adjoin"] : []), ...(write ? ["-write", output, "null:"] : [output])];
    {
        expect(runConvertCliSync(args, files)).toMatchObject({ exitCode: 0 });
    }
    expect([...files.keys()].sort()).toEqual([...names].sort());
    for (const [index, name] of names.entries()) {
        const image = decodeImage(files.get(name)!);
        expect([image.width, image.height]).toEqual([1, 1]);
        const overwritten = pattern.endsWith(".png") && !single && names.length === 1;
        const expected = index === 0 && !overwritten ? [255, 0, 0, 255] : [0, 0, 255, 255];
        expect([...image.data]).toEqual(expected);
        if (pattern.endsWith(".gif")) {
            const bytes = files.get(name)!;
            expect((await sharp(bytes, { animated: true }).metadata()).pages).toBe(names.length === 1 ? 2 : 1);
            if (names.length === 1) expect([...await sharp(bytes, { animated: true }).ensureAlpha().raw().toBuffer()]).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
        }
    }
});

for (const retained of [false, true])
for (const command of ["compare", "montage"])
it(`unescapes ${command} output once (retained=${retained})`, async () => {
    const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const input = retained ? { filesystem:filesystem, cwd: "/" } : files;
    expect(await runMagickCli(["-size", "1x1", "xc:red", "in.png"], input)).toMatchObject({ exitCode: 0 });
    expect(await runMagickCli([command, "in.png", "in.png", "frame%%%%d.png"], input)).toMatchObject({ exitCode: 0 });
    const names = retained ? (await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort() : [...files.keys()];
    expect(names.sort()).toEqual(["frame%%d.png", "in.png"]);
});
