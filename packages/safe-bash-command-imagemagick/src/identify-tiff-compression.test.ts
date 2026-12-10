import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage, encodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts";
import { createIdentifyCommand, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

const methods = [
    ["lzw", "LZW"], ["deflate", "Zip"], ["jpeg", "JPEG"], ["none", "None"], ["packbits", "RLE"]
] as const;

for (const route of ["sync", "buffered", "retained", "command"] as const) {
    it.each(["lsb", "msb"] as const)(`reports each TIFF's compression through both property spellings (${route}, %s)`, async endian => {
        const files = new Map<string, Uint8Array>();
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const image = decodeImage(sharp({ create: { width: 3, height: 2, channels: 3, background: "red" } }).png().toBufferSync());
        for (const [compression] of methods) {
            const bytes = encodeImage(image, { format: "tiff", tiffCompression: compression, tiffEndian: endian }).data;
            const path = `/${compression}.tif`;
            files.set(path, bytes);
            await writeFuseFile(fs, path, bytes);
        }
        const args = ["-format", "%f: %C %[compression]\n", ...files.keys()];
        let result;
        if (route === "sync") result = runIdentifyCliSync(args, files);
        else if (route === "buffered" || route === "retained") {
            result = await runIdentifyCli(args, route === "buffered" ? files : { filesystem: fs, cwd: "/" });
        } else {
            let stdout = "", stderr = "";
            const status = await createIdentifyCommand().execute({
                command: "identify", args: createCommandArguments(args).args,
                cwd: "/", env: {}, fs:fs, signal: new AbortController().signal,
                stdin: (async function* () {})(),
                stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            });
            result = { ...status, stdout, stderr };
        }
        expect(result).toEqual({
            exitCode: 0, stderr: "",
            stdout: methods.map(([method, name]) => `${method}.tif: ${name} ${name}\n`).join("")
        });
    });
}

it("keeps an explicit output compression setting ahead of input TIFF metadata", () => {
    const bytes = sharp({ create: { width: 3, height: 2, channels: 3, background: "red" } })
        .tiff({ compression: "lzw" }).toBufferSync();
    expect(runConvertCliSync(["in.tif", "-compress", "None", "-format", "%C|%[compression]", "info:"], new Map([["in.tif", bytes]])))
        .toEqual({ exitCode: 0, stdout: "None|None", stderr: "" });
});
