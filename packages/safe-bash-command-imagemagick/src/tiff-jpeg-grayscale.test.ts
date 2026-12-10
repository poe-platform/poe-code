import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { decodeTiffImage, encodeTiffImage, readTiffHeader, decodeJpegImage } from "@poe-code/image-ast";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["command", "retained", "buffered", "sync"] as const) {
    for (const quality of [[], ["-quality", "90"]]) {
        it.each([
            { options: [], compression: "JPEG", channels: 1 },
            { options: ["-type", "TrueColor"], compression: "JPEG", channels: 3 },
            { options: ["-type", "TrueColorAlpha"], compression: "JPEG", channels: 3 },
            { options: ["-type", "TrueColor"], compression: "None", channels: 3 },
            { options: ["-type", "TrueColor", "-type", "Grayscale"], compression: "JPEG", channels: 1 },
            { options: ["-colorspace", "sRGB", "-type", "Grayscale"], compression: "JPEG", channels: 1 },
            { options: ["-type", "Grayscale"], compression: "JPEG", channels: 1 },
            { options: ["-colorspace", "sRGB", "-type", "TrueColor"], compression: "JPEG", channels: 3 },
            { options: ["-type", "Grayscale"], compression: "None", channels: 1 },
            { options: ["-type", "Grayscale"], compression: "LZW", channels: 1 }
        ])(`${mode} ${quality}: preserves TIFF color model for $options $compression`, async ({ options, compression, channels }) => {
            const width = 17, height = 9;
            const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : (Math.floor(i / 4) % 16) * 17);
            const input = encodeTiffImage({ width, height, data, space: "b-w", hasAlpha: false, format: "tiff", channels: 1, depth: "uchar", density: 72 }, { tiffIntegerDepth: 4 });
            const files = new Map([["/in.tif", input]]), fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/in.tif", input);
            const argv = ["/in.tif", ...options, ...quality, "-compress", compression, "-write", "/copy.tif", "-format", "%[colorspace]", "-write", "info:/space", "/out.tif"];
            let stderr = "";
            const argumentValues = createCommandArguments(argv);
            const result = mode === "command" ? await createMagickCommand().execute({
                command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
                signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write() {} },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            }) : mode === "sync" ? runMagickCliSync(argv, files)
                : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
            expect(result.exitCode, stderr).toBe(0);
            const bytes = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out.tif") : files.get("/out.tif")!;
            const copy = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/copy.tif") : files.get("/copy.tif")!;
            expect(copy).toEqual(bytes);
            const space = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/space") : files.get("/space")!;
            expect(new TextDecoder().decode(space)).toBe(options.includes("sRGB") && options.includes("TrueColor") ? "sRGB" : "Gray");
            expect(mode === "command" || mode === "retained" ? await readFuseFile(fs, "/in.tif") : files.get("/in.tif")).toEqual(input);
            const header = readTiffHeader(bytes);
            expect(header.samplesPerPixel).toBe(channels);
            expect(header.photometric).toBe(channels === 1 ? 1 : compression === "JPEG" ? 6 : 2);
            if (compression === "JPEG") {
                expect(header.bitsPerSample).toBe(8);
                for (const [i, offset] of header.stripOffsets.entries()) {
                    const jpeg = decodeJpegImage(bytes.subarray(offset, offset + header.stripByteCounts[i]!));
                    expect(jpeg.channels).toBe(channels);
                }
            }
            const decoded = decodeTiffImage(bytes);
            expect([decoded.width, decoded.height]).toEqual([width, height]);
            if (compression !== "JPEG") expect(decoded.data).toEqual(data);
            else expect(Math.max(...decoded.data.map((value, i) => Math.abs(value - data[i]!)))).toBeLessThan(20);
        });
    }
}
