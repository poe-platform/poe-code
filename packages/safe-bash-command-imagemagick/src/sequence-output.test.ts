import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli } from "./index.js";

for (const mode of ["buffered", "retained", "command"] as const)
for (const format of ["png", "jpeg", "bmp"])
for (const write of [false, true])
for (const numbered of [false, true])
for (const count of [1, 2])
it(`preserves sequence frames: ${mode}, ${format}, write=${write}, numbered=${numbered}, count=${count}`, async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const files = new Map<string, Uint8Array>();
    const output = `out${numbered ? "%02d" : ""}.${format}`;
    const args = ["-size", "1x1", "xc:red", ...(count === 2 ? ["xc:blue"] : []), ...(write ? ["-write", output, "null:"] : [output])];
    if (mode === "command") {
        const command = createMagickCommand(), arguments_ = createCommandArguments(args);
        const sink = { async write() {} };
        expect(await command.execute({ command: command.name, args: arguments_.args, argumentValues: arguments_, cwd: "/", env: {}, fs: filesystem, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: sink, stderr: sink } as CommandContext)).toEqual({ exitCode: 0 });
    } else {
        expect(await runMagickCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" })).toMatchObject({ exitCode: 0 });
    }
    const names = Array.from({ length: count }, (_, index) => `out${numbered ? String(index).padStart(2, "0") : count > 1 ? `-${index}` : ""}.${format}`);
    expect(mode === "buffered" ? [...files.keys()].sort() : (await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(names);
    for (const [index, name] of names.entries()) {
        const image = decodeImage(mode === "buffered" ? files.get(name)! : await readFuseFile(filesystem, `/${name}`));
        expect([image.width, image.height]).toEqual([1, 1]);
        const expected = index === 0 ? [255, 0, 0, 255] : [0, 0, 255, 255];
        for (const [channel, value] of expected.entries()) expect(Math.abs(image.data[channel]! - value)).toBeLessThanOrEqual(format === "jpeg" ? 2 : 0);
    }
});
