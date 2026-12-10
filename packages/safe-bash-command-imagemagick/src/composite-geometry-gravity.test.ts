import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2: the image operator aligns the geometry box, while
// standalone composite aligns the actual resized overlay.
for (const mode of ["command", "buffered", "retained", "sync"] as const)
for (const entry of ["magick", "convert", "composite"] as const)
it.each([
    { gravity: "center", geometry: "50x50+0+0", size: "70x46", width: 50, height: 33, x: 25, y: 25, standaloneX: 25, standaloneY: 33 },
    { gravity: "north", geometry: "50x50+0+0", size: "70x46", width: 50, height: 33, x: 25, y: 0, standaloneX: 25, standaloneY: 0 },
    { gravity: "south", geometry: "50x50+0+0", size: "70x46", width: 50, height: 33, x: 25, y: 50, standaloneX: 25, standaloneY: 67 },
    { gravity: "east", geometry: "50x50+0+0", size: "70x46", width: 50, height: 33, x: 50, y: 25, standaloneX: 50, standaloneY: 33 },
    { gravity: "west", geometry: "50x50+0+0", size: "70x46", width: 50, height: 33, x: 0, y: 25, standaloneX: 0, standaloneY: 33 },
    { gravity: "southeast", geometry: "50x50+0+0", size: "70x46", width: 50, height: 33, x: 50, y: 50, standaloneX: 50, standaloneY: 67 },
    { gravity: "center", geometry: "50x50+0+0", size: "46x70", width: 33, height: 50, x: 25, y: 25, standaloneX: 33, standaloneY: 25 },
    { gravity: "southeast", geometry: "50x50+0+0", size: "46x70", width: 33, height: 50, x: 50, y: 50, standaloneX: 67, standaloneY: 50 },
    { gravity: "southeast", geometry: "50x50+3+7", size: "70x46", width: 50, height: 33, x: 47, y: 43, standaloneX: 47, standaloneY: 60 },
    { gravity: "center", geometry: "50x50-3-7", size: "70x46", width: 50, height: 33, x: 22, y: 18, standaloneX: 22, standaloneY: 26 },
    { gravity: "southeast", geometry: "50x33+0+0", size: "70x46", width: 50, height: 33, x: 50, y: 67, standaloneX: 50, standaloneY: 67 },
    { gravity: "", geometry: "50x50+10+10", size: "70x46", width: 50, height: 33, x: 10, y: 10, standaloneX: 10, standaloneY: 10 },
    { gravity: "southeast", geometry: "+3+7", size: "70x46", width: 70, height: 46, x: 27, y: 47, standaloneX: 27, standaloneY: 47 },
    { gravity: "southeast", geometry: "50x+0+0", size: "70x46", width: 50, height: 33, x: 50, y: 67, standaloneX: 50, standaloneY: 67 },
    { gravity: "southeast", geometry: "x50+0+0", size: "46x70", width: 33, height: 50, x: 67, y: 50, standaloneX: 67, standaloneY: 50 },
])(`${mode} ${entry}: $size at $gravity $geometry`, async ({ gravity, geometry, size, width, height, x, y, standaloneX, standaloneY }) => {
    const base = ["/base.ppm"], overlay = ["/overlay.ppm"];
    const settings = [...(gravity ? ["-gravity", gravity] : []), "-geometry", geometry];
    const argv = [
        ...(entry === "composite" ? ["composite", ...overlay, ...base, ...settings]
            : [...(entry === "convert" ? ["convert"] : []), ...base, ...overlay, ...settings, "-composite"]),
        "-depth", "8", "rgb:/out"
    ];
    const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, dimensions, pixel] of [["/base.ppm", "100x100", [255, 0, 0]], ["/overlay.ppm", size, [0, 0, 255]]] as const) {
        const [w, h] = dimensions.split("x").map(Number);
        const bytes = Buffer.concat([Buffer.from(`P6\n${w} ${h}\n255\n`), Buffer.from(Array.from({ length: w! * h! }, () => pixel).flat())]);
        files.set(path, bytes);
        await writeFuseFile(filesystem, path, bytes);
    }
    let exitCode: number, stderr = "";
    if (mode === "command") {
        const argumentValues = createCommandArguments(argv);
        ({ exitCode } = await createMagickCommand().execute({
            command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        }));
    } else {
        const result = mode === "sync" ? runMagickCliSync(argv, files)
            : await runMagickCli(argv, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
        ({ exitCode, stderr } = result);
    }
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
    const output = mode === "command" || mode === "retained" ? await readFuseFile(filesystem, "/out") : files.get("/out")!;
    const left = entry === "composite" ? standaloneX : x, top = entry === "composite" ? standaloneY : y;
    expect(output.length).toBe(100 * 100 * 3);
    let mismatches = 0;
    for (let row = 0; row < 100; row++) for (let col = 0; col < 100; col++) {
        const blue = col >= left && col < left + width && row >= top && row < top + height;
        const offset = (row * 100 + col) * 3;
        if (output[offset] !== (blue ? 0 : 255) || output[offset + 1] !== 0 || output[offset + 2] !== (blue ? 255 : 0)) mismatches++;
    }
    expect(mismatches).toBe(0);
});
