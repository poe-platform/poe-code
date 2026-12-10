import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import sharp from "@poe-code/image-ast";
import fixtures from "./identify-png-ping-palette-fixtures.json" with { type: "json" };
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";

for (const mode of ["buffered", "retained", "sync", "identify", "magick"])
for (const kind of ["palette-alpha", "palette-opaque", "rgb"])
for (const expression of ["pixel:p{100,100}", "pixel:1", "hex:p{100,100}"])
it.each([
    { options: [], ping: false },
    { options: ["-ping"], ping: true },
    { options: ["-ping", "+ping"], ping: false }
])(`identify PNG ${kind} ${expression} (${mode}): $options`, async ({ options, ping }) => {
    const path = "/in.png";
    const bytes = kind === "rgb"
        ? await sharp(new Uint8Array([242, 244, 255]), { raw: { width: 1, height: 1, channels: 3 } }).png().toBuffer()
        : Buffer.from(fixtures.find(fixture => fixture.name === kind)!.base64, "base64");
    const files = new Map([[path, bytes]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, path, bytes);
    const args = [...options, "-format", `%[${expression}]\n`, path];
    let result;
    if (mode === "sync") result = runIdentifyCliSync(args, files);
    else if (mode === "buffered" || mode === "retained") result = await runIdentifyCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
    else {
        const command = mode === "magick" ? createMagickCommand() : createIdentifyCommand();
        const argumentValues = createCommandArguments([...(mode === "magick" ? ["identify"] : []), ...args]);
        let stdout = "", stderr = "";
        const status = await command.execute({
            command: command.name, args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        result = { ...status, stdout, stderr };
    }
    if (ping) {
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toBe("\n");
        expect(result.stderr).toContain("Can't get virtual pixels");
    } else {
        const pixel = expression === "pixel:1" ? "255,255,255" : "242,244,255";
        const expected = expression.startsWith("hex:") ? `F2F4FF${kind === "rgb" ? "" : "FF"}`
            : kind === "rgb" ? `srgb(${pixel})` : `srgba(${pixel},1)`;
        expect(result).toEqual({ exitCode: 0, stdout: `${expected}\n`, stderr: "" });
    }
});
