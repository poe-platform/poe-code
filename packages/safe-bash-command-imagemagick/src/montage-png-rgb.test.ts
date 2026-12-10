import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";

import { onTestFinished, expect, it } from "vitest";
import { createMagickCommand, createMontageCommand, runMontageCli, runMontageCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI headers and big-endian RGBA16 samples.
for (const mode of ["magick", "montage", "retained", "buffered", "sync"] as const) {
    for (const destination of ["-", "/sheet.png"]) {
        it.each([
            { coder: "png24", colors: ["#dc502080", "#2060c040"], depth: 8, type: 2, hex: "dcdc50502020ffff20206060c0c0ffff" },
            { coder: "png24", colors: ["#123456789abc", "#101120213031"], depth: 8, type: 2, hex: "121256569a9affff101020203030ffff" },
            { coder: "png48", colors: ["#dc502080", "#2060c040"], depth: 16, type: 2, hex: "dcdc50502020ffff20206060c0c0ffff" },
            { coder: "png48", colors: ["#123456789abc", "#101120213031"], depth: 16, type: 2, hex: "123456789abcffff101120213031ffff" },
            { coder: "png32", colors: ["#dc502080", "#2060c040"], depth: 8, type: 6, hex: "dcdc50502020808020206060c0c04040" }
        ])(`${mode} ${destination}: encodes $coder with $colors`, async ({ coder, colors, depth, type, hex }) => {
            const args = ["-background", "none", ...colors.map(color => `xc:${color}`), "-geometry", "+0+0", "-tile", "2x1", `${coder}:${destination}`];
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            const files = new Map<string, Uint8Array>();
            let output: Uint8Array;
            if (mode === "magick" || mode === "montage") {
                const chunks: Uint8Array[] = [];
                let stderr = "";
                const result = await (mode === "magick" ? createMagickCommand() : createMontageCommand()).execute({
                    command: mode, args: mode === "magick" ? ["montage", ...args] : args,
                    cwd: "/", env: {}, fs:fs, signal: new AbortController().signal,
                    stdin: (async function* () {})(),
                    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
                    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
                });
                expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
                output = destination === "-" ? Buffer.concat(chunks) : await readFuseFile(fs, destination);
            } else {
                const result = mode === "sync" ? runMontageCliSync(args, files)
                    : await runMontageCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
                output = destination === "-" ? result.stdoutBytes! : mode === "retained" ? await readFuseFile(fs, destination) : files.get(destination)!;
            }
            const header = new DataView(output.buffer, output.byteOffset, output.byteLength);
            expect([header.getUint32(16), header.getUint32(20), output[24], output[25], output[28]]).toEqual([2, 1, depth, type, 0]);
            const image = decodeImage(output);
            const samples = image.data16 ?? Uint16Array.from(image.data, value => value * 257);
            const rgba = Buffer.alloc(samples.length * 2);
            samples.forEach((value, index) => rgba.writeUInt16BE(value, index * 2));
            expect(rgba.toString("hex")).toBe(hex);
        });
    }
}
