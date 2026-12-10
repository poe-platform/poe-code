import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./colorspace-imported-gray-fixtures.json" with { type: "json" };

// Original: ArtifexSoftware/ghostpdl aa5e4d93b223eb4193e3d846a53cf0182aa8752e,
// libpng/contrib/testpngs/gray-16-1.8-tRNS.png, SHA256
// 5b7b3179a4ad997f1d12ae020cb28536d89e71086118bd93e5774cd2de14e236.
// gray8 is its native -depth 8 derivative; no-gamma removes only gAMA/cHRM.
// Metadata and unchanged pixels verified with ImageMagick 7.1.2-32 Q16-HDRI.
for (const mode of ["command", "retained", "buffered", "sync"] as const) {
    for (const inputName of ["input.png", "gray8.png", "no-gamma.png"] as const) {
        it.each([
            { name: "copy", options: [], converted: false },
            { name: "gray-noop", options: ["-colorspace", "Gray"], converted: false },
            { name: "srgb", options: ["-colorspace", "sRGB"], converted: true },
            { name: "gray-tag-srgb", options: ["-colorspace", "Gray", "-colorspace", "sRGB"], converted: true },
            { name: "srgb-gamma-control", options: ["-colorspace", "sRGB", "-set", "gamma", "0.65909", "-colorspace", "sRGB"], converted: false }
        ])(`${mode}: ${inputName} $name preserves pixels and sets gamma`, async ({ name, options, converted }) => {
            const input = Buffer.from(fixtures[inputName], "base64");
            const gamma = converted || inputName === "no-gamma.png" && name !== "srgb-gamma-control" ? "0.454545" : "0.65909";
            const files = new Map<string, Uint8Array>([["/in.png", input]]);
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/in.png", input);
            const argv = ["/in.png", ...options, "-format", "%[gamma]", "-write", "info:/gamma", "/out.png"];
            const args = createCommandArguments(argv);
            let stderr = "";
            const result = mode === "command" ? await createMagickCommand().execute({
                command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs:fs,
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            }) : mode === "sync" ? runMagickCliSync(argv, files)
                : await runMagickCli(argv, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
            expect(result.exitCode).toBe(0);
            expect("stderr" in result ? result.stderr : stderr).toBe("");
            const output = mode === "buffered" || mode === "sync" ? files.get("/out.png")! : await readFuseFile(fs, "/out.png");
            const metadata = mode === "buffered" || mode === "sync" ? files.get("/gamma")! : await readFuseFile(fs, "/gamma");
            expect(new TextDecoder().decode(metadata)).toBe(gamma);
            const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
            let pngGamma: number | undefined;
            for (let pos = 8; pos + 12 <= output.length; pos += view.getUint32(pos) + 12) {
                if (String.fromCharCode(...output.subarray(pos + 4, pos + 8)) === "gAMA") pngGamma = view.getUint32(pos + 8);
            }
            expect(pngGamma).toBe(inputName === "no-gamma.png" && (name === "copy" || name === "gray-noop")
                ? undefined : Math.round(Number(gamma) * 100000));
            const decoded = decodeImage(output), original = decodeImage(input);
            expect([decoded.width, decoded.height]).toEqual([original.width, original.height]);
            const pixels = decoded.data16 ?? decoded.data, originalPixels = original.data16 ?? original.data;
            expect(Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength)
                .equals(Buffer.from(originalPixels.buffer, originalPixels.byteOffset, originalPixels.byteLength))).toBe(true);
        });
    }
}
