import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Native ImageMagick 7: percentage crops with defined gravity select one region.
for (const mode of ["command", "buffered", "retained", "sync"] as const) {
    it.each([
        [["-gravity", "center"], "50%", [[4, 3, 1, 1]]],
        [["-gravity", "southeast"], "50x40%", [[4, 2, 3, 3]]],
        [["-gravity", "northwest"], "50%", [[4, 3, 0, 0]]],
        [["-gravity", "north"], "50%", [[4, 3, 1, 0]]],
        [["-gravity", "northeast"], "50%", [[4, 3, 3, 0]]],
        [["-gravity", "west"], "50%", [[4, 3, 0, 1]]],
        [["-gravity", "east"], "50%", [[4, 3, 3, 1]]],
        [["-gravity", "southwest"], "50%", [[4, 3, 0, 2]]],
        [["-gravity", "south"], "50%", [[4, 3, 1, 2]]],
        [[], "50%", [[4, 3, 0, 0], [3, 3, 4, 0], [4, 2, 0, 3], [3, 2, 4, 3]]],
        [["-gravity", "center", "+gravity"], "50%", [[4, 3, 0, 0], [3, 3, 4, 0], [4, 2, 0, 3], [3, 2, 4, 3]]],
        [["-gravity", "none"], "50%", [[4, 3, 0, 0], [3, 3, 4, 0], [4, 2, 0, 3], [3, 2, 4, 3]]],
        [["-gravity", "undefined"], "50%", [[4, 3, 0, 0], [3, 3, 4, 0], [4, 2, 0, 3], [3, 2, 4, 3]]],
        [["-gravity", "center"], "50x50%+0+0", [[4, 3, 1, 1]]],
        [["-gravity", "center"], "4x3", [[4, 3, 0, 0], [3, 3, 4, 0], [4, 2, 0, 3], [3, 2, 4, 3]]],
    ] as const)(`crops percentages with %j %s (${mode})`, async (options, geometry, tiles) => {
        const input = new Uint8Array([...new TextEncoder().encode("P5\n7 5\n255\n"), ...Array.from({ length: 35 }, (_, i) => i + 1)]);
        const files = new Map([["/input.pgm", input]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.pgm", input);
        const args = ["/input.pgm", ...options, "-crop", geometry, "/tile-%02d.png"];
        let stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: filesystem,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        }) : mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode).toBe(0);
        expect("stderr" in result ? result.stderr : stderr).toBe("");
        const retained = mode === "command" || mode === "retained";
        const names = retained ? (await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort() : [...files.keys()].map(path => path.slice(1));
        expect(names.filter(name => name.startsWith("tile-")).sort()).toEqual(tiles.map((_, i) => `tile-${String(i).padStart(2, "0")}.png`));
        for (const [index, [width, height, x, y]] of tiles.entries()) {
            const path = `/tile-${String(index).padStart(2, "0")}.png`;
            const output = decodeImage(retained ? await readFuseFile(filesystem, path) : files.get(path)!);
            expect([output.width, output.height]).toEqual([width, height]);
            expect(output.virtualCanvas).toEqual({ width: 7, height: 5, x, y });
            const pixels = [];
            for (let row = y; row < y + height; row++) {
                for (let col = x; col < x + width; col++) {
                    const value = row * 7 + col + 1;
                    pixels.push(value, value, value, 255);
                }
            }
            expect(output.data).toEqual(new Uint8Array(pixels));
        }
    });
}
