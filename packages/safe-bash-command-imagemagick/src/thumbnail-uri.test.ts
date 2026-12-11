import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

const input = new Uint8Array([...new TextEncoder().encode("P5\n3 2\n255\n"), 1, 2, 3, 4, 5, 6]);

// URI expectations verified against native ImageMagick.

    it.each([
        ["plain.pgm", "./plain.pgm"],
        ["frame 1.pgm", "./frame%201.pgm"],
        ["p%20.pgm", "./p%2520.pgm"],
        ["frames/p%20.pgm", "./frames/p%2520.pgm"],
        ["é#+.pgm", "./%C3%A9%23%2B.pgm"],
        ["a!$&'()+,;=@[]~_.-.pgm", "./a%21%24%26%27%28%29%2B%2C%3B%3D%40%5B%5D~_.-.pgm"],
        ["/frame 1.pgm", "file:///frame%201.pgm"],
    ])(`sync encodes thumbnail URI for %s`, async (filename, uri) => {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await mkdirFusePath(filesystem, "/frames", { recursive: true });
        await writeFuseFile(filesystem, filename.startsWith("/") ? filename : `/${filename}`, input);
        const files = new Map([[filename, input]]);
        const argv = [filename, "-thumbnail", "2x2", "-write", "out.png", "-format", "%[Thumb::URI]", "info:"];
        let stdout = "", stderr = "";
        {
            const result = runMagickCliSync(argv, files);
            expect(result.exitCode, result.stderr).toBe(0);
            stdout = result.stdout;
            stderr = result.stderr;
        }
        expect(stderr).toBe("");
        expect(stdout).toBe(uri);
        const bytes = files.get("out.png")!;
        expect(decodeImage(bytes).properties?.["Thumb::URI"]).toBe(uri);
    });
