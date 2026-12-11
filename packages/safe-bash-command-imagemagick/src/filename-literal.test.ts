import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCli, runConvertCliSync } from "./index.js";

for (const write of [false, true])
for (const [pattern, names, single = false] of [
    ["frame%d.png", ["frame%d.png"], true],
    ["frame%d.png", ["frame%d-0.png", "frame%d-1.png"]],
    ["frame%%.png", ["frame%%-0.png", "frame%%-1.png"]],
    ["frame%d.gif", ["frame%d-0.gif"]],
    ["frame%02d.gif", ["frame%02d-0.gif"]],
] as const)
it(`honors filename:literal: sync, write=${write}, ${pattern}`, async () => {

    const files = new Map<string, Uint8Array>();
    const output = pattern;
    const args = ["-size", "1x1", "xc:red", ...(single ? [] : ["xc:blue"]), "-define", "filename:literal=true", ...(write ? ["-write", output, "+define", "filename:literal", "null:"] : [output])];
    {
        expect(runConvertCliSync(args, files)).toMatchObject({ exitCode: 0 });
    }
    expect([...files.keys()].sort()).toEqual([...names].sort());
    for (const [index, name] of names.entries()) {
        const image = decodeImage(files.get(name)!);
        expect([image.width, image.height]).toEqual([1, 1]);
        const expected = index === 0 ? [255, 0, 0, 255] : [0, 0, 255, 255];
        expect([...image.data]).toEqual(expected);
        if (pattern.endsWith(".gif")) {
            const bytes = files.get(name)!;
            expect((await sharp(bytes, { animated: true }).metadata()).pages).toBe(names.length === 1 ? 2 : 1);
            if (names.length === 1) expect([...await sharp(bytes, { animated: true }).ensureAlpha().raw().toBuffer()]).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
        }
    }
});

for (const retained of [false, true])
for (const reset of [["+define", "filename:literal"], ["-define", "filename:literal=false"], []])
it(`preserves default expansion after reset ${reset.join(" ")} (retained=${retained})`, async () => {
    const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const settings = reset.length ? ["-define", "filename:literal=true", ...reset] : [];
    expect(await runMagickCli(["-size", "1x1", "xc:red", "xc:blue", ...settings, "frame%02d.png"], retained ? { filesystem:filesystem, cwd: "/" } : files)).toMatchObject({ exitCode: 0 });
    const names = retained ? (await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort() : [...files.keys()];
    expect(names.sort()).toEqual(["frame00.png", "frame01.png"]);
});

for (const write of ["final", "-write", "+write"])
for (const count of [1, 2])
for (const setting of ["literal", "default", "reset", "false"])
it(`preserves bracketed filename properties: sync, ${write}, frames=${count}, ${setting}`, async () => {

    const files = new Map<string, Uint8Array>();
    const settings = setting === "default" ? [] : ["-define", "filename:literal=true", ...(setting === "reset" ? ["+define", "filename:literal"] : setting === "false" ? ["-define", "filename:literal=false"] : [])];
    const output = "out-%[filename:tag].ppm";
    const args = ["xc:red", ...(count === 2 ? ["xc:lime"] : []), "-depth", "8", "-set", "filename:tag", "snap", ...settings, ...(write === "final" ? [output] : [write, output, "+append", "rgb:-"])];
    let stdout: Uint8Array;
    {
        const result = runConvertCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        stdout = result.stdoutBytes ?? new TextEncoder().encode(result.stdout);
    }
    const literal = setting === "literal";
    const name = literal ? `out-%[filename:tag]${count === 2 ? "-0" : ""}.ppm` : "out-snap.ppm";

    expect([...files.keys()]).toEqual([name]);
    const red = "50360a3120310a3235350aff0000", lime = "50360a3120310a3235350a00ff00";
    expect(Buffer.from(files.get(name)!).toString("hex")).toBe(count === 1 ? red : literal ? red + lime : lime);
    expect(Buffer.from(stdout).toString("hex")).toBe(write === "final" ? "" : count === 1 ? "ff0000" : "ff000000ff00");
});
