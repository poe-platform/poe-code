import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished } from "vitest";
import { createIdentifyCommand, runIdentifyCliSync } from "./index.js";

// cwebp/webpmux lossless 2x1 red/blue frames. ImageMagick 7.1.2-37
// reports Delay: 70x1000 and Delay: 130x1000 in verbose output.
const webp = Buffer.from("UklGRoQAAABXRUJQVlA4WAoAAAACAAAAAQAAAAAAQU5JTQYAAAD/////AABBTk1GKAAAAAAAAAAAAAEAAAAAAEYAAAJWUDhMDwAAAC8BAAAABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAEAAAAAAIIAAAJWUDhMDwAAAC8BAAAABxDR//4HIqL/AQA=", "base64");

// Read the container's duration fields independently of the image decoder.
const durations: number[] = [];
for (let offset = 12; offset + 8 <= webp.length;) {
    const length = webp.readUInt32LE(offset + 4);
    if (webp.toString("ascii", offset, offset + 4) === "ANMF") durations.push(webp.readUIntLE(offset + 20, 3));
    offset += 8 + length + (length & 1);
}

it.each(["/input.webp", "webp:-"])("reports source millisecond ticks through public identify: %s", async operand => {
    const fs = createMemoryFuseFileSystem(), original = Buffer.from(webp);
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.webp", webp);
    const identify = async (options: string[], selector: string) => {
        const command = createIdentifyCommand();
        const argumentValues = createCommandArguments([...options, operand + selector]);
        let stdout = "", stderr = "";
        const result = await command.execute({
            command: command.name, args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
            signal: new AbortController().signal,
            stdin: (async function* () { yield webp; })(),
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        return { ...result, stdout, stderr };
    };
    expect(durations).toEqual([70, 130]);
    for (const ping of ["-ping", "+ping"]) {
        for (const { selector, frames } of [
            { selector: "[0-1]", frames: [0, 1] },
            { selector: "[1,0,1]", frames: [1, 0, 1] }
        ]) {
            expect(await identify([ping, "-format", "%T\\n"], selector)).toEqual({
                exitCode: 0, stdout: frames.map(frame => `${durations[frame]}\n`).join(""), stderr: ""
            });
        }
    }
    const verbose = await identify(["-verbose"], "[0-1]");
    expect(verbose).toMatchObject({ exitCode: 0, stderr: "" });
    expect(verbose.stdout.split("\n").filter(line => line.trimStart().startsWith("Delay:")))
        .toEqual(durations.map(delay => `  Delay: ${delay}x1000`));
    expect(webp).toEqual(original);
    expect(await readFuseFile(fs, "/input.webp")).toEqual(new Uint8Array(original));
});

it("reports the same source ticks through synchronous identify", () => {
    expect(runIdentifyCliSync(["-ping", "-format", "%T\\n", "/input.webp[0-1]"], new Map([["/input.webp", webp]])))
        .toEqual({ exitCode: 0, stdout: "70\n130\n", stderr: "" });
});
