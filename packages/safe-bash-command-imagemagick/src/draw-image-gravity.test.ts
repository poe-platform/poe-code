import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli } from "./index.js";

// Full RGBA8 footprints checked with ImageMagick 7.1.2-35 Q16-HDRI.
// Over includes the final edge pixel; Copy uses the ordinary clipped footprint.
const cases = [
    ...([
        ["none", 1, 2], ["northwest", 1, 2], ["north", 5, 2], ["northeast", 7, 2],
        ["west", 1, 6], ["center", 5, 6], ["east", 7, 6],
        ["southwest", 1, 6], ["south", 5, 6], ["southeast", 7, 6],
    ] as const).map(([gravity, x, y]) => ({
        name: `${gravity} resized overlay`, settings: ["-gravity", gravity],
        draw: 'image over 1,2 4,2 "stamp.ppm"', x, y, width: 5, height: 3,
    })),
    { name: "natural size inset", settings: ["-gravity", "southeast"], draw: 'image over 1,2 0,0 "stamp.ppm"', x: 9, y: 6, width: 3, height: 3 },
    { name: "negative offsets", settings: ["-gravity", "center"], draw: 'image over -1,-2 0,0 "stamp.ppm"', x: 4, y: 2, width: 3, height: 3 },
    { name: "transformed coordinates", settings: ["-gravity", "southeast"], draw: 'translate 1,1 image over 1,1 0,0 "stamp.ppm"', x: 8, y: 6, width: 3, height: 3 },
    { name: "Copy operator", settings: ["-gravity", "center"], draw: 'image copy 0,0 0,0 "stamp.ppm"', x: 5, y: 4, width: 2, height: 2 },
    { name: "default gravity", settings: [], draw: 'image over 1,2 0,0 "stamp.ppm"', x: 1, y: 2, width: 3, height: 3 },
    { name: "reset gravity", settings: ["-gravity", "southeast", "+gravity"], draw: 'image over 1,2 0,0 "stamp.ppm"', x: 1, y: 2, width: 3, height: 3 },
    { name: "rectangle control", settings: ["-gravity", "center", "-fill", "blue"], draw: "rectangle 0,0 2,2", x: 0, y: 0, width: 3, height: 3 },
];

for (const mode of ["command", "map", "filesystem"] as const) {
    it.each(cases)(`${mode}: $name`, async ({ settings, draw, x, y, width, height }) => {
        const stamp = Buffer.concat([Buffer.from("P6\n2 2\n255\n"), Buffer.from([0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255])]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await mkdirFusePath(fs, "/drawing", { recursive: true });
        await writeFuseFile(fs, "/drawing/stamp.ppm", stamp);
        const args = ["-size", "12x10", "xc:red", ...settings, "-draw", draw, "-depth", "8", "rgba:-"];
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args,
            cwd: "/drawing", env: {}, fs:fs, stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { write: async bytes => { stdout.push(bytes); } },
            stderr: { write: async bytes => { stderr.push(bytes); } },
        }) : await runConvertCli(args, mode === "map" ? new Map([["stamp.ppm", stamp]]) : { filesystem: fs, cwd: "/drawing" });
        expect("stderr" in result ? result.stderr : Buffer.concat(stderr).toString()).toBe("");
        expect(result.exitCode).toBe(0);
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
        const expected = new Uint8Array(12 * 10 * 4);
        for (let row = 0; row < 10; row++) for (let column = 0; column < 12; column++) {
            const blue = column >= x && column < x + width && row >= y && row < y + height;
            expected.set(blue ? [0, 0, 255, 255] : [255, 0, 0, 255], (row * 12 + column) * 4);
        }
        expect(Uint8Array.from(bytes)).toEqual(expected);
    });
}
