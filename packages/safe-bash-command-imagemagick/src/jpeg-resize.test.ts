import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import fixture from "./jpeg-resize-cases.json" with { type: "json" };

// Native ImageMagick Q16-HDRI, jpeg:fancy-upsampling=off. Grayscale avoids
// conflating reduced IDCT with chroma upsampling. Source: (x*37+y*53)%256.
for (const mode of ["command", "retained", "buffered", "sync"] as const)
it(`preserves full JPEG samples before ordinary and inline resize (${mode})`, async () => {
    const jpeg = Buffer.from(fixture.jpeg, "base64");
    const identity = Buffer.from(fixture.identity, "base64");
    const png = await sharp(identity, { raw: { width: 128, height: 16, channels: 4 } }).png().toBuffer();
    const files = new Map([["/input.jpg", jpeg], ["/input.png", png]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [name, bytes] of files) await writeFuseFile(filesystem, name, bytes);
    const outputs: Uint8Array[] = [];
    for (const [input, operators] of [
        ["/input.jpg", []],
        ["/input.jpg", ["-resize", "32x4"]],
        ["/input.jpg", ["+repage", "-resize", "32x4"]],
        ["/input.png", ["-resize", "32x4"]],
        ["/input.jpg[32x4]", []],
        ["/input.jpg[32x32]", []],
        ["/input.jpg[25%]", []],
        ["/input.jpg[32x4+0+0]", []],
    ] as const) {
        const args = ["-define", "jpeg:fancy-upsampling=off", input, ...operators, "PNG24:/out.png"];
        let stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: filesystem,
            stdin: (async function* () {})(), signal: new AbortController().signal, registerCleanup() {},
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }) : mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode, "stderr" in result ? result.stderr : stderr).toBe(0);
        const output = decodeImage(mode === "command" || mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!);
        expect([output.width, output.height]).toEqual(outputs.length ? [32, 4] : [128, 16]);
        outputs.push(output.data);
    }
    expect(Buffer.from(outputs[0]!)).toEqual(identity);
    expect(outputs[1]).toEqual(outputs[2]);
    expect(outputs[1]).toEqual(outputs[3]);
    for (const index of [4, 5, 6]) expect(outputs[index]).toEqual(outputs[1]);
    const crop = new Uint8Array(32 * 4 * 4);
    for (let y = 0; y < 4; y++) crop.set(identity.subarray(y * 128 * 4, (y * 128 + 32) * 4), y * 32 * 4);
    expect(outputs[7]).toEqual(crop);
    const expected = Buffer.from(fixture.resize, "base64");
    expect(Math.max(...outputs[1]!.map((value, i) => Math.abs(value - expected[i]!)))).toBeLessThanOrEqual(1);
});
