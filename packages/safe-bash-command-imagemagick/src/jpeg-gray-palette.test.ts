import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick/ImageMagick a2f899788762a57a6a1ff8855c822ce373eb2348, www/image/objects.jpg.
// SHA256 56ebc2239f4e0c650b8e5d7986bd65e878af08e633aeabc5ac177fe93d6d8bc6.
// Pixel hashes and identify output recorded with ImageMagick 7.1.2-35 Q16-HDRI.
const input = readFileSync(new URL("./fixtures/jpeg-palette/objects.jpg", import.meta.url));
const originalHash = "de032bdf4ab546919faf114b43ef3940bd36e280b343fbc607c9884cec2e77ba";
const cycleHash = "a5d5447531c1b4e4d3867aeffa44cdb2cbc28d8b36a6fccd13396585c4e5ef45";
const format = "%r|%[channels]|%A|%[opaque]";

for (const mode of ["sync", "map", "filesystem", "command"]) {
    async function run(args: string[], bytes: Uint8Array = input) {
        const files = new Map([["/input.jpg", bytes]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.jpg", bytes);
        let stdout = "", stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: filesystem,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        }) : mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "map" ? files : { filesystem:filesystem, cwd: "/" });
        expect(result.exitCode).toBe(0);
        expect("stderr" in result ? result.stderr : stderr).toBe("");
        return { stdout: "stdout" in result ? result.stdout : stdout, output: async () =>
            mode === "sync" || mode === "map" ? files.get("/output.png")! : readFuseFile(filesystem, "/output.png") };
    }

    it(`${mode}: identifies the grayscale JPEG palette without alpha`, async () => {
        for (const args of [
            ["identify", "-format", format, "/input.jpg"],
            ["identify", "-ping", "-format", format, "/input.jpg"],
            ["/input.jpg", "-format", format, "info:"],
        ]) expect((await run(args)).stdout).toBe("PseudoClass Gray |gray  2.0|Undefined|True");
        const verbose = (await run(["identify", "-verbose", "/input.jpg"])).stdout;
        expect(verbose).toContain("  Colormap entries: 256\n");
        const palette = verbose.split("  Colormap:\n")[1]!.split("  Properties:")[0]!;
        expect(palette.trim().split("\n")).toHaveLength(256);
        expect(palette).toContain("0: (0,0,0) #000000 black");
        expect(palette).toContain("255: (255,255,255) #FFFFFF white");
    });

    it.each([
        { operations: [], hash: originalHash },
        { operations: ["-cycle", "1"], hash: cycleHash },
        { operations: ["-cycle", "1", "-cycle", "-1"], hash: originalHash },
    ])(`${mode}: matches native grayscale JPEG pixels for $operations`, async ({ operations, hash }) => {
        const result = await run(["/input.jpg", ...operations, "/output.png"]);
        const image = decodeImage(await result.output());
        expect([image.width, image.height, image.hasAlpha]).toEqual([256, 171, false]);
        expect(createHash("sha256").update(image.data).digest("hex")).toBe(hash);
    });

    it.each(["srgb", "cmyk"] as const)(`${mode}: preserves %s JPEG direct storage`, async space => {
        const bytes = encodeImage({ width: 2, height: 1, data: Uint8Array.of(32, 32, 32, 255, 200, 200, 200, 255),
            format: "raw", space, channels: space === "cmyk" ? 4 : 3, depth: "uchar", density: 72, hasAlpha: false }, { format: "jpeg" }).data;
        const expected = space === "cmyk" ? "DirectClass CMYK |cmyk  4.0|Undefined|True" : "DirectClass sRGB |srgb  3.0|Undefined|True";
        expect((await run(["identify", "-format", format, "/input.jpg"], bytes)).stdout).toBe(expected);
        expect((await run(["/input.jpg", "-format", format, "info:"], bytes)).stdout).toBe(expected);
    });
}
