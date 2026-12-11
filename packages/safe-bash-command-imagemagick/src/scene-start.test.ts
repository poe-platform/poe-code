import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCli, runConvertCliSync } from "./index.js";

for (const write of [false, true])
for (const [scene, pngNames, gifNames] of [
    [undefined, ["out00.png", "out01.png"], ["out-0.gif", "out-1.gif"]],
    ["0", ["out00.png", "out01.png"], ["out-0.gif", "out-1.gif"]],
    ["+7", ["out07.png", "out08.png"], ["out-7.gif", "out-8.gif"]],
    ["-2", ["out-2.png", "out-1.png"], ["out--2.gif", "out--1.gif"]],
    ["-1", ["out-1.png", "out00.png"], ["out--1.gif", "out-0.gif"]],
] as const)
for (const [pattern, names] of [
    ["out%02d.png", pngNames],
    ["out.gif", gifNames],
] as const)
it(`starts output numbering: scene=${scene}, sync, write=${write}, ${pattern}`, async () => {

    const files = new Map<string, Uint8Array>();
    const output = pattern;
    const args = ["-size", "1x1", "xc:red", "xc:blue", "+adjoin", ...(scene === undefined ? [] : ["-scene", String(scene)]), ...(write ? ["-write", output, "null:"] : [output])];
    {
        expect(runConvertCliSync(args, files)).toMatchObject({ exitCode: 0 });
    }
    expect([...files.keys()].sort()).toEqual([...names].sort());
    for (const [index, name] of names.entries()) {
        const image = decodeImage(files.get(name)!);
        expect([image.width, image.height]).toEqual([1, 1]);
        const expected = index === 0 ? [255, 0, 0, 255] : [0, 0, 255, 255];
        expect([...image.data]).toEqual(expected);
    }
});

for (const retained of [false, true])
it(`captures the scene number at each write (retained=${retained})`, async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const files = new Map<string, Uint8Array>();
    const result = await runMagickCli(["-size", "1x1", "xc:red", "xc:blue", "-scene", "7", "-write", "first%02d.png", "-scene", "12", "last%02d.png"], retained ? { filesystem:filesystem, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0 });
    expect(retained ? (await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort() : [...files.keys()].sort()).toEqual(["first07.png", "first08.png", "last12.png", "last13.png"]);
});
