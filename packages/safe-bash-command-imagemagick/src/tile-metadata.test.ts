import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli } from "./index.js";

for (const mode of ["map", "filesystem"] as const) {
    it(`${mode}: preserves TILE input identity without changing pixels or ordinary formats`, async () => {
        const colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [64, 128, 192]];
        const ppm = Uint8Array.from([...new TextEncoder().encode("P6\n2 2\n255\n"), ...colors.flat()]);
        const files = new Map([["tile.ppm", ppm.slice()]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/tile.ppm", ppm);
        const input = mode === "map" ? files : { filesystem, cwd: "/" };
        const read = async (path: string) => mode === "map" ? files.get(path)! : readFuseFile(filesystem, "/" + path);
        const result = await runConvertCli([
            "-size", "5x3", "TILE:tile.ppm", "-write", "out.png", "-format", "%m:%wx%h", "info:out.meta"
        ], input);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(new TextDecoder().decode(await read("out.meta"))).toBe("TILE:5x3");
        const image = decodeImage(await read("out.png"));
        expect([image.width, image.height]).toEqual([5, 3]);
        expect([...image.data]).toEqual(Array.from({ length: 15 }, (_, i) => [
            ...colors[(Math.floor(i / 5) % 2) * 2 + (i % 5) % 2]!, 255
        ]).flat());
        for (const [path, expected] of [["tile.ppm", "PPM:2x2"], ["out.png", "PNG:5x3"]] as const) {
            expect((await runConvertCli([path, "-format", "%m:%wx%h", "info:out.meta"], input)).exitCode).toBe(0);
            expect(new TextDecoder().decode(await read("out.meta"))).toBe(expected);
        }
        expect(await read("tile.ppm")).toEqual(ppm);
    });
}
