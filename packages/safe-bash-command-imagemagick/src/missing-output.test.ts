import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync, runMagickCliSync } from "./index.js";

    for (const command of ["magick", "convert"] as const) {
        it(`rejects omitted outputs without touching files and preserves valid destinations (${command}, sync)`, async () => {
            const input = await sharp(Uint8Array.from([255, 0, 0, 255, 0, 255, 0, 255]), { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer();
            const sentinel = new TextEncoder().encode("unrelated existing file");
            for (const seeded of [false, true]) {
                for (const tail of [["-strip"], ["-crop"], ["-resize", "50%"], ["-crop", "1x1"], ["-set", "comment"], ["-format", "%wx%h"], ["-write", "/copy.png"], ["-strip", "/out/-strip"], ["null:"], ["-format", "%wx%h", "info:"], ["-write", "/copy.png", "null:"], ["-resize", "50%", "/resized.png"], ["-crop", "1x1+0+0", "/cropped.png"]]) {
                    const target = tail.at(-1)!;
                    const files = new Map<string, Uint8Array>([["/input.png", input], ["/sentinel", sentinel]]);
                    if (seeded) files.set(target, sentinel);
                    const originalFiles = new Map(files);

                    const filesystem = createMemoryFuseFileSystem();
                    onTestFinished(() => filesystem.destroy());
                    await mkdirFusePath(filesystem, "/out", { recursive: true });
                    for (const [path, bytes] of files) await writeFuseFile(filesystem, path.startsWith("/") ? path : `/${path}`, bytes);
                    const args = ["/input.png", ...tail];

                    const result = (command === "magick" ? runMagickCliSync : runConvertCliSync)(args, files);
                    const read = async (path: string) => files.get(path);
                    const valid = ["/out/-strip", "null:", "info:", "/resized.png", "/cropped.png"].includes(target) || seeded && tail.length === 1;
                    expect(result.exitCode === 0, JSON.stringify({ tail, seeded })).toBe(valid);
                    if (!valid) {
                        if (tail.length > 1) expect(result.exitCode).toBe(11);
                        expect(files).toEqual(originalFiles);
                        expect(result.stderr).toContain("missing");
                        if (seeded) expect(await read(target)).toEqual(sentinel);
                        else expect(files.has(target)).toBe(false);
                    } else if (target === "info:") expect(result.stdout).toBe("2x1");
                    else if (target !== "null:") {
                        const image = decodeImage((await read(target))!);
                        expect([image.width, image.height]).toEqual(target === "/resized.png" || target === "/cropped.png" ? [1, 1] : [2, 1]);
                        if (tail.length === 1 || target === "/out/-strip") expect(image.data).toEqual(decodeImage(input).data);
                    }
                    if (valid && tail.includes("-write")) expect(decodeImage((await read("/copy.png"))!).data).toEqual(decodeImage(input).data);
                    expect(await read("/input.png")).toEqual(input);
                    expect(await read("/sentinel")).toEqual(sentinel);
                }
            }
        });
    }
