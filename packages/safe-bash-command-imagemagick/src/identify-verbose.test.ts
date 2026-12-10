import { setattrFusePath, createMemoryFuseFileSystem, writeFuseFile, statFusePath } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { onTestFinished, expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

it.each(["sync", "map", "sdk", "command"])("uses decoded PDF rendering intent through %s", async route => {
    const doc = PdfDocument.create();
    doc.addPage([2, 2]);
    const result = await identify(doc.save(), "/input.pdf", route);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("  Rendering intent: Undefined\n");
});

// Native JPEG with a comment, 300-DPI density and camera/GPS EXIF tags.
const jpeg = Uint8Array.from(Buffer.from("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", "base64"));

async function identify(bytes: Uint8Array, path: string, route: string, args = ["-verbose", path]) {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, path, bytes);
    if (route === "sync") return runMagickCliSync(["identify", ...args], new Map([[path, bytes]]));
    if (route === "map") return runMagickCli(["identify", ...args], new Map([[path, bytes]]));
    if (route === "sdk") return runMagickCli(["identify", ...args], { filesystem:filesystem, cwd: "/" });
    const argumentValues = createCommandArguments(["identify", ...args]);
    let stdout = "", stderr = "";
    const status = await createMagickCommand().execute({ command: "magick", args: argumentValues.args, argumentValues,
        fs: filesystem, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    return { ...status, stdout, stderr };
}

it.each(["sync", "sdk", "command"])("reports JPEG metadata and profiles (%s)", async route => {
    const result = await identify(jpeg, "/exif.jpg", route);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(result.stdout).toMatch(/^Image:\n {2}Filename: \/exif.jpg\n/);
    for (const line of [
        "  Format: JPEG (Joint Photographic Experts Group JFIF format)", "  Mime type: image/jpeg",
        "  Class: DirectClass", "  Geometry: 70x46+0+0", "  Resolution: 300x300", "  Units: PixelsPerInch",
        "  Type: TrueColor", "  Depth: 8-bit", "  Gamma: 0.454545", "  Background color: white",
        "  Interlace: None", "  Page geometry: 70x46+0+0", "  Compression: JPEG", "  Quality: 92",
        "  Orientation: RightTop", "  Profiles:", "    Profile-exif: 388 bytes", "  Properties:",
        "    comment: hello world", "    exif:Model: EOS 5D", "    exif:Make: Canon", "    exif:Artist: Jane",
        "    exif:DateTimeOriginal: 2024:01:02 03:04:05", "    exif:FNumber: 14/5", "    exif:PhotographicSensitivity: 200",
        "    exif:ExposureTime: 1/125", "    exif:FocalLength: 50/1", "    exif:GPSLatitude: 50/1,30/1,0/1",
        "  Number pixels: 3220"
    ]) expect(result.stdout.split("\n")).toContain(line);
    expect(result.stdout).toContain("    signature: f9443a7ffe73f6d70a54c55e71fdde278484ad82a4cff7794db7e48eb15fe0a8\n");
    expect((await identify(jpeg, "/exif.jpg", route, ["-verbose", "-format", "%wx%h", "/exif.jpg"])).stdout).toBe("70x46");
});

for (const route of ["sync", "sdk", "command"]) {
    it.each(["png", "tiff"] as const)(`reports %s metadata and literal properties (${route})`, async format => {
        const bytes = encodeImage({ width: 2, height: 1, data: Uint8Array.of(20, 20, 20, 128, 180, 180, 180, 255),
            hasAlpha: true, channels: 2, space: "b-w", format, depth: "uchar", density: 72,
            resolution: { x: 80, y: 90, unit: "cm" }, virtualCanvas: { width: 5, height: 4, x: 1, y: 2 },
            properties: { comment: "literal %w and %h", "date:create": "2024-01-02T03:04:05+00:00" }
        }, { format }).data;
        const result = await identify(bytes, `/input.${format}`, route);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        for (const line of ["  Class: DirectClass", "  Units: PixelsPerCentimeter", "  Type: GrayscaleAlpha",
            `  Mime type: image/${format}`, "  Properties:", "    comment: literal %w and %h", "  Number pixels: 2"])
            expect(result.stdout.split("\n")).toContain(line);
        if (format === "png") expect(result.stdout).toContain("  Page geometry: 5x4+1+2\n");
    });

    it(`reports GIF frame timing, disposal, scene and colormap (${route})`, async () => {
        const bytes = encodeImage({ width: 2, height: 2, pageHeight: 1, pages: 2,
            data: Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255, 255, 255, 0, 255),
            format: "gif", space: "srgb", depth: "uchar", channels: 3, hasAlpha: false, density: 72,
            delay: [120, 230], loop: 3, disposal: [2, 3]
        }, { format: "gif" }).data;
        const result = await identify(bytes, "/movie.gif", route);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const frames = result.stdout.split("Image:\n").slice(1);
        expect(frames).toHaveLength(2);
        for (let scene = 0; scene < frames.length; scene++) {
            for (const line of ["  Class: PseudoClass", "  Compression: LZW", "  Iterations: 3",
                `  Delay: ${scene === 0 ? 12 : 23}x100`, `  Dispose: ${scene === 0 ? "Background" : "Previous"}`,
                `  Scene: ${scene} of 2`, "  Colormap:"])
                expect(frames[scene]!.split("\n")).toContain(line);
        }
        expect(frames[0]).toMatch(/ {4}0: \(/);
    });
}

it("reports real filesystem timestamps without inventing dates for byte inputs", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.jpg", jpeg);
    await setattrFusePath(filesystem, "/input.jpg", { atimeNs: 1700000000000000000n, mtimeNs: 1700000000000000000n });
    const stat = await statFusePath(filesystem, "/input.jpg");
    const result = await runIdentifyCli(["-verbose", "/input.jpg"], { filesystem:filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(result.stdout).toContain(`    date:create: ${new Date(Number(stat.ctimeNs! / 1000000n)).toISOString().slice(0, 19) + "+00:00"}\n`);
    expect(result.stdout).toContain("    date:modify: 2023-11-14T22:13:20+00:00\n");
    expect(runIdentifyCliSync(["-verbose", "/input.jpg"], new Map([["/input.jpg", jpeg]])).stdout).not.toContain("date:modify:");
});

// Add only an APP2 ICC segment, retaining the JPEG's EXIF, comment and pixels.
const icc = readFileSync(new URL("./fixtures/icc/srgb.icc", import.meta.url));
const app2 = Buffer.alloc(18);
app2.set([0xff, 0xe2]);
app2.writeUInt16BE(icc.length + 16, 2);
app2.write("ICC_PROFILE\0", 4);
app2.set([1, 1], 16);
const taggedJpeg = Buffer.concat([jpeg.subarray(0, 2), app2, icc, jpeg.subarray(2)]);

it.each(["sync", "map", "sdk", "command"])("expands ICC text without losing existing JPEG properties (%s)", async route => {
    const tagged = await identify(taggedJpeg, "/input.jpg", route);
    const plain = await identify(jpeg, "/input.jpg", route);
    expect(tagged).toMatchObject({ exitCode: 0, stderr: "" });
    expect(plain).toMatchObject({ exitCode: 0, stderr: "" });
    for (const line of [
        "    icc:description: Artifex Software sRGB ICC Profile",
        "    icc:copyright: Copyright Artifex Software 2011"
    ]) {
        expect(tagged.stdout.split("\n")).toContain(line);
        expect(plain.stdout).not.toContain(line);
    }
    expect(plain.stdout).not.toContain("icc:");
    expect(plain.stdout).not.toContain("Profile-icc:");
    expect(tagged.stdout).toContain(`    Profile-icc: ${icc.length} bytes\n`);
    for (const line of ["    exif:Make: Canon", "    comment: hello world",
        "    signature: f9443a7ffe73f6d70a54c55e71fdde278484ad82a4cff7794db7e48eb15fe0a8"]) {
        expect(tagged.stdout.split("\n")).toContain(line);
        expect(plain.stdout.split("\n")).toContain(line);
    }
});
