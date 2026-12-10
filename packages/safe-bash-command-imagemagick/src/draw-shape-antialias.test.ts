import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli } from "./index.js";

// ImageMagick 7.1.2: x=6..19 at y=22, 8-bit gray.
for (const mode of ["command", "map"] as const)
for (const width of [1, 2])
it.each([
    "polyline 5,35 20,5 35,35",
    "polygon 5,35 20,5 35,35",
    "path 'M 5,35 L 20,5 L 35,35'",
    "circle 20,20 20,8",
    "ellipse 20,20 12,12 0,360",
])(`${mode}, width ${width}: antialiased %s`, async draw => {
    const args = ["-size", "40x40", "xc:white", "-fill", "none", "-stroke", "black", "-strokewidth", String(width), "-draw", draw, "-crop", "14x1+6+22", "+repage", "-depth", "8", "gray:-"];
    const stdout: Uint8Array[] = [];
    const fixtureFs1 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs1.destroy());
    const result = mode === "map" ? await runConvertCli(args, new Map()) : await createMagickCommand().execute({
        command: "magick", args: createCommandArguments(args).args,
        cwd: "/", env: {}, fs: (fixtureFs1),
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async bytes => { stdout.push(bytes); } },
        stderr: { write: async () => {} },
    });
    expect(result.exitCode).toBe(0);
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
    const curve = draw.startsWith("circle") || draw.startsWith("ellipse");
    expect(Buffer.from(bytes).toString("hex")).toBe(curve
        ? width === 1 ? "ffff00d0ffffffffffffffffffff" : "ffa40022ffffffffffffffffffff"
        : width === 1 ? "ffffffffff5b5bffffffffffffff" : "ffffffffd40000d4ffffffffffff");
});

it.each(["polyline 5,35 20,5 35,35", "path 'M 5,35 L 20,5 L 35,35'", "circle 20,20 20,8"])("honors +antialias for %s", async draw => {
    const result = await runConvertCli(["-size", "40x40", "xc:white", "-fill", "none", "-stroke", "black", "+antialias", "-draw", draw, "-depth", "8", "gray:-"], new Map());
    expect(result.exitCode).toBe(0);
    expect(new Set(result.stdoutBytes)).toEqual(new Set([0, 255]));
});

it("composites translucent corners once and leaves separate subpaths disconnected", async () => {
    const result = await runConvertCli(["-size", "40x40", "xc:white", "-fill", "none", "-stroke", "rgba(0,0,0,0.5)", "-strokewidth", "2", "-draw", "path 'M 5,35 L 20,5 L 35,35 M 5,38 L 35,38'", "-depth", "8", "gray:-"], new Map());
    expect(result.exitCode).toBe(0);
    expect(Math.min(...result.stdoutBytes!)).toBe(127);
    expect(result.stdoutBytes![20 * 40 + 20]).toBe(255);
});
