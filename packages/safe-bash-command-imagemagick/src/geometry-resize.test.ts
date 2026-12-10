import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli } from "./index.js";

for (const mode of ["buffered", "retained", "command"]) {
    it.each([
        ["50%", 35, 23], ["35x35", 35, 23], ["x23", 35, 23],
        ["20x20!", 20, 20], ["200x200", 200, 131],
        ["+5+5", 70, 46], ["20x20+0+0", 70, 46]
    ] as const)(`resolves geometry %s in ${mode} mode`, async (geometry, width, height) => {
        const files = new Map<string, Uint8Array>();
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const args = ["rose:", "-geometry", geometry, "out.png"];
        if (mode === "command") {
            const command = createMagickCommand(), argumentValues = createCommandArguments(args);
            const result = await command.execute({ command: command.name, args: argumentValues.args, argumentValues,
                cwd: "/", env: {}, fs: filesystem, signal: new AbortController().signal,
                stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
            expect(result.exitCode).toBe(0);
        } else {
            expect((await runMagickCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" })).exitCode).toBe(0);
        }
        const output = decodeImage(mode === "buffered" ? files.get("out.png")! : await readFuseFile(filesystem, "/out.png"));
        expect([output.width, output.height]).toEqual([width, height]);
    });
}

for (const mode of ["buffered", "retained"]) {
    it(`resizes the current list in order with the selected filter in ${mode} mode`, async () => {
        const fixtureFs1 = createMemoryFuseFileSystem();
        onTestFinished(() => fixtureFs1.destroy());
        const input = mode === "buffered" ? new Map<string, Uint8Array>() : { filesystem: (fixtureFs1), cwd: "/" };
        const result = await runMagickCli(["rose:", "-size", "100x80", "xc:white", "-geometry", "50%", "-size", "10x8", "xc:red", "-format", "%wx%h\n", "info:"], input);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("35x23\n50x40\n10x8\n");
        const args = ["rose:", "-filter", "Point"];
        const actual = await runMagickCli([...args, "-geometry", "50%", "-format", "%[signature]", "info:"], input);
        const expected = await runMagickCli([...args, "-resize", "50%", "-format", "%[signature]", "info:"], input);
        expect(actual.exitCode).toBe(0);
        expect(expected.exitCode).toBe(0);
        expect(actual.stdout).toBe(expected.stdout);
    });
}
