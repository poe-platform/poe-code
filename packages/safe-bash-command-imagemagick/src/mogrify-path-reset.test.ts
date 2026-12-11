import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    it.each([
        { reset: ["+path"], missing: false },
        { reset: ["-path", "b"], missing: false },
        { reset: ["+path", "+path"], missing: false },
        { reset: ["+path"], missing: true }
    ])(`resets the mogrify destination per input (sync): %j`, async ({ reset, missing }) => {
        const encoder = new TextEncoder();
        const files = new Map([
            ["a/x.ppm", encoder.encode("P3\n1 1\n255\n255 0 0\n")],
            ["b/x.ppm", encoder.encode("P3\n1 1\n255\n0 0 255\n")],
            ["a/color.v1.ppm", encoder.encode("P3\n1 1\n255\n170 70 30\n")]
        ]);
        const originals = new Map(files);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const dir of ["a", "b", "dest"]) await mkdirFusePath(filesystem, `/${dir}`);
        for (const [path, bytes] of files) await writeFuseFile(filesystem, `/${path}`, bytes);
        const argv = ["mogrify", "-negate", "-path", "dest", "a/x.ppm", ...reset, missing ? "b/missing.ppm" : "b/x.ppm"];

        let result;
        {
            result = runMagickCliSync(argv, files);
        }
        expect(result).toEqual({
            exitCode: missing ? 1 : 0, stdout: "",
            stderr: missing ? "mogrify: unable to open image 'b/missing.ppm': No such file or directory\n" : ""
        });
        const paths = [...files.keys()];
        expect(paths.sort()).toEqual(["a/color.v1.ppm", "a/x.ppm", "b/x.ppm", "dest/x.ppm"]);
        for (const path of ["a/x.ppm", "a/color.v1.ppm"]) {
            expect(files.get(path)).toEqual(originals.get(path));
        }
        for (const [path, pixels] of [
            ["dest/x.ppm", [0, 255, 255, 255]],
            ["b/x.ppm", missing ? [0, 0, 255, 255] : [255, 255, 0, 255]]
        ] as const) {
            const bytes = files.get(path)!;
            expect(Array.from(decodeImage(bytes).data)).toEqual(pixels);
        }
    });
