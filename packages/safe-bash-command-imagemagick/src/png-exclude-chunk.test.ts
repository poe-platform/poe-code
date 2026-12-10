import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { decodeImage } from "@poe-code/image-ast";

import { onTestFinished, expect, it } from "vitest";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573,
// vcl/qa/cppunit/png/data/cs5n2c08.png (32x32 RGB, gamma 1.0).
// SHA256: 028fa49fbba3954c2eba27a4c3607196e87c1dae74192df3b3ad7afe5e0a3f0c
const source = readFileSync(new URL("./fixtures/strip-gamma.png", import.meta.url));
const physical = Buffer.from("00000009704859730000162500000b1301d4b085a6", "hex");

function chunks(bytes: Uint8Array): Map<string, Uint8Array> {
    const result = new Map<string, Uint8Array>();
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 8; offset < bytes.length;) {
        const length = view.getUint32(offset);
        result.set(new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8)), bytes.slice(offset + 8, offset + 8 + length));
        offset += length + 12;
    }
    return result;
}

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
    for (const destination of ["/output.png", "png:-", "/output-%d.png"]) it.each([
        { options: [], gamma: true, resolution: true },
        { options: ["-define", "png:exclude-chunk=gAMA"], gamma: false, resolution: true },
        { options: ["-define", "png:exclude-chunk=all"], gamma: false, resolution: false },
        { options: ["-define", "png:exclude-chunk=pHYs"], gamma: true, resolution: false },
        { options: ["-define", "png:exclude-chunk= gAmA , pHyS "], gamma: false, resolution: false },
        { options: ["-define", "png:exclude-chunk=IHDR,PLTE,IDAT,IEND,unknown"], gamma: true, resolution: true },
        { options: ["-define", "png:exclude-chunk=all", "+define", "png:exclude-chunk"], gamma: true, resolution: true },
        { options: ["-define", "png:exclude-chunk=all", "-define", "png:exclude-chunk="], gamma: true, resolution: true },
        { options: ["-define", "png:exclude-chunk=gAMA", "-define", "png:exclude-chunk=pHYs"], gamma: true, resolution: false },
        { options: ["-strip", "-define", "png:exclude-chunk=gAMA"], gamma: false, resolution: false },
        { options: ["-strip", "-define", "png:exclude-chunk=pHYs"], gamma: false, resolution: false }
    ])(`${mode} ${destination.replace("%d", "numbered")}: excludes only requested PNG metadata $options`, async ({ options, gamma, resolution }) => {
        const input = Buffer.concat([source.subarray(0, 33), physical, source.subarray(33)]);
        const original = Buffer.from(input);
        const files = new Map<string, Uint8Array>([["/input.png", input]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input.png", input);
        const args = ["/input.png", ...options, "-write", "/single.png", "-write", "/frame-%d.png", destination];
        let stdout: Uint8Array;
        if (mode === "command") {
            const parts: Uint8Array[] = [];
            let stderr = "";
            const result = await createMagickCommand().execute({ command: "magick", args,
                cwd: "/", env: {}, fs:fs, signal: new AbortController().signal,
                stdin: (async function* () {})(),
                stdout: { async write(bytes) { parts.push(bytes.slice()); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            });
            expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
            stdout = new Uint8Array(Buffer.concat(parts));
        } else {
            const result = mode === "sync" ? runMagickCliSync(args, files)
                : await runMagickCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            stdout = result.stdoutBytes!;
        }
        for (const path of ["/single.png", "/frame-0.png", destination.replace("%d", "0")]) {
            const output = path === "png:-" ? stdout : mode === "command" || mode === "retained" ? await readFuseFile(fs, path) : files.get(path)!;
            const metadata = chunks(output);
            expect(metadata.get("gAMA"), path).toEqual(gamma ? Uint8Array.of(0, 1, 134, 160) : undefined);
            expect(metadata.get("pHYs"), path).toEqual(resolution ? Uint8Array.of(0, 0, 22, 37, 0, 0, 11, 19, 1) : undefined);
            for (const critical of ["IHDR", "IDAT", "IEND"]) expect(metadata.has(critical), path).toBe(true);
            expect(decodeImage(output)).toMatchObject({ width: 32, height: 32, data: decodeImage(source).data });
        }
        expect(input).toEqual(original);
        expect(await readFuseFile(fs, "/input.png")).toEqual(new Uint8Array(original));
        expect(files.get("/input.png")).toEqual(original);
    });
}

for (const mode of ["buffered", "retained", "sync"] as const) {
    it(`captures exclusions at each intermediate write (${mode})`, async () => {
        const input = Buffer.concat([source.subarray(0, 33), physical, source.subarray(33)]);
        const files = new Map<string, Uint8Array>([["/input.png", input]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input.png", input);
        const args = ["/input.png", "-define", "png:exclude-chunk=gAMA", "-write", "/gamma.png",
            "-define", "png:exclude-chunk=pHYs", "-write", "/resolution-%d.png",
            "+define", "png:exclude-chunk", "/preserved.png"];
        const result = mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        for (const [path, gamma, resolution] of [["/gamma.png", false, true], ["/resolution-0.png", true, false], ["/preserved.png", true, true]] as const) {
            const output = mode === "retained" ? await readFuseFile(fs, path) : files.get(path)!;
            expect(chunks(output).has("gAMA"), path).toBe(gamma);
            expect(chunks(output).has("pHYs"), path).toBe(resolution);
        }
    });
}
