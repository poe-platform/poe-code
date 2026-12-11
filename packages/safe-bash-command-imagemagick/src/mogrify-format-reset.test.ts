import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMogrifyCliSync } from "./index.js";

for (const scenario of ["reset", "explicit", "dotted", "unset", "missing", "trailing"] as const)
it(`resets only the mogrify output format (sync, ${scenario})`, async () => {
    const originals = new Map([
        ["a/x.ppm", new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n")],
        ["b/x.ppm", new TextEncoder().encode("P3\n1 1\n255\n0 0 255\n")],
        ["a/color.v1.ppm", new TextEncoder().encode("P3\n1 1\n255\n170 70 30\n")]
    ]);
    const files = new Map(originals);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const directory of ["a", "b", "dest"]) await mkdirFusePath(fs, "/" + directory);
    for (const [path, bytes] of originals) await writeFuseFile(fs, "/" + path, bytes);
    const target = scenario === "dotted" ? "a/color.v1.ppm" : scenario === "missing" ? "b/missing.ppm" : "b/x.ppm";
    const args = ["-path", "dest", ...(scenario === "unset" ? [] : ["-format", "png", "a/x.ppm"]),
        ...(scenario === "explicit" ? ["-format", "ppm"] : ["+format"]), ...(scenario === "trailing" ? [] : [target])];
    let stdout = "", stderr = "";
    let exitCode: number;
    {
        ({ exitCode, stdout, stderr } = runMogrifyCliSync(args, files));
    }
    expect({ exitCode, stdout, stderr }).toEqual({
        exitCode: scenario === "missing" ? 1 : 0, stdout: "",
        stderr: scenario === "missing" ? "mogrify: unable to open image 'b/missing.ppm': No such file or directory\n" : ""
    });
    const expected = new Map<string, number[]>();
    if (scenario !== "unset") expected.set("x.png", [255, 0, 0, 255]);
    if (scenario === "dotted") expected.set("color.v1.ppm", [170, 70, 30, 255]);
    else if (scenario !== "missing" && scenario !== "trailing") expected.set("x.ppm", [0, 0, 255, 255]);

    const outputs = [...files.keys()].filter(path => path.startsWith("dest/")).map(path => path.slice(5));
    expect(outputs.sort()).toEqual([...expected.keys()].sort());
    for (const [name, pixels] of expected) {
        const bytes = files.get("dest/" + name)!;
        expect(Array.from(decodeImage(bytes).data)).toEqual(pixels);
    }
    for (const [path, bytes] of originals) {
        expect(files.get(path)).toEqual(bytes);
    }
});
