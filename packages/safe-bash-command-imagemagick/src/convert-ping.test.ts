import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { readFileSync } from "node:fs";
import * as raster from "./image-raster.js";
import { expect, it, onTestFinished, vi } from "vitest";
import { createMagickCommand, runMagickCli, runMagickCliSync, runConvertCliSync, runIdentifyCliSync } from "./index.js";

const { data: png } = encodeImage({ width: 2, height: 2, density: 72, channels: 4, hasAlpha: true, space: "srgb", depth: "uchar", format: "png",
    data: Uint8Array.of(10, 20, 30, 255, 60, 70, 80, 255, 150, 160, 170, 255, 200, 210, 220, 255) }, { format: "png" });
const broken = png.slice();
// Keep all metadata and chunk lengths intact, but invalidate the compressed raster.
for (let offset = 8; offset < broken.length;) {
    const size = new DataView(broken.buffer).getUint32(offset);
    if (String.fromCharCode(...broken.subarray(offset + 4, offset + 8)) === "IDAT") broken.fill(0, offset + 8, offset + 8 + size);
    offset += size + 12;
}

async function run(route: string, args: string[], bytes = png) {
    const files = new Map([["/in.png", bytes], ["/out.txt", new TextEncoder().encode("unchanged")]]);
    if (route === "sync") return { result: runMagickCliSync(args, files), output: files.get("/out.txt") };
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, value] of files) await writeFuseFile(filesystem, path, value);
    if (route === "sdk") return { result: await runMagickCli(args, { filesystem, cwd: "/" }), output: await readFuseFile(filesystem, "/out.txt") };
    const argumentValues = createCommandArguments(args);
    let stdout = "", stderr = "";
    const result = await createMagickCommand().execute({ command: "magick", args: argumentValues.args, argumentValues,
        fs: filesystem, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    return { result: { ...result, stdout, stderr }, output: await readFuseFile(filesystem, "/out.txt") };
}

it.each(["sync", "sdk", "command"])("accepts conversion ping through %s", async route => {
    expect((await run(route, ["-ping", "/in.png", "-format", "%w %h", "info:"])).result)
        .toEqual({ exitCode: 0, stdout: "2 2", stderr: "" });
});

for (const route of ["sync", "sdk"]) {
    it.each([
        { args: ["-ping", "/in.png"], succeeds: true },
        { args: ["+ping", "-ping", "/in.png"], succeeds: true },
        { args: ["-ping", "/in.png", "+ping"], succeeds: true },
        { args: ["-ping", "+ping", "/in.png"], succeeds: false },
        { args: ["/in.png", "-ping"], succeeds: false },
        { args: ["-ping", "/in.png", "+ping", "/in.png"], succeeds: false },
    ])(`applies read settings in order without decoding ping inputs (${route}): $args`, async ({ args, succeeds }) => {
        const { result } = await run(route, [...args, "-format", "%w %h", "info:"], broken);
        expect(result.exitCode, result.stderr).toBe(succeeds ? 0 : 1);
        expect(result.stdout).toBe(succeeds ? "2 2" : "");
    });
    it(`shares identify metadata and restores pixel statistics (${route})`, async () => {
        const format = "%w:%h:%[mean]:%k;";
        const metadata = runIdentifyCliSync(["-ping", "-format", format, "/in.png"], new Map([["/in.png", png]]));
        const pixels = runIdentifyCliSync(["+ping", "-format", format, "/in.png"], new Map([["/in.png", png]]));
        expect(metadata.stdout).not.toBe(pixels.stdout);
        expect((await run(route, ["-ping", "/in.png", "+ping", "/in.png", "-format", format, "info:"])).result)
            .toEqual({ exitCode: 0, stdout: metadata.stdout + pixels.stdout, stderr: "" });
    });
    it.each([["-ping", "/in.png", "-resize", "invalid"], ["-ping", "/in.png", "-format"], ["-ping=invalid", "/in.png"]])(`preserves existing output on invalid arguments (${route}): %j`, async (...args) => {
        const { result, output } = await run(route, [...args, "info:/out.txt"]);
        expect(result.exitCode).not.toBe(0);
        expect(new TextDecoder().decode(output)).toBe("unchanged");
    });
}

it("keeps ping before legacy convert inputs when leading operators are queued", () => {
    expect(runConvertCliSync(["-format", "%w %h", "-ping", "/in.png", "info:"], new Map([["/in.png", broken]])))
        .toEqual({ exitCode: 0, stdout: "2 2", stderr: "" });
});

for (const route of ["sync", "sdk"]) it(`keeps conversion TIFF ping statistics consistent with identify (${route})`, async () => {
    const bytes = encodeImage({ width: 2, height: 1, density: 72, data: Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 255),
        channels: 3, hasAlpha: false, space: "srgb", format: "raw", depth: "uchar", bitsPerSample: 8 }, { format: "tiff" }).data;
    const format = "%w|%h|%z|%[min]|%[max]|%[mean]|%k|%[entropy]|%[standard-deviation]|%[opaque]|%[type]";
    const expected = runIdentifyCliSync(["-ping", "-format", format, "/in.png"], new Map([["/in.png", bytes]]));
    expect(expected.exitCode).toBe(0);
    expect((await run(route, ["-ping", "/in.png", "-format", format, "info:"], bytes)).result).toEqual(expected);
});

it("reads a 4096x4096 image within a 64 KiB input budget without raster decoding", async () => {
    const bytes = readFileSync(new URL("./fixtures/gif-delay-4096.gif", import.meta.url));
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/large.gif", bytes);
    const decode = vi.spyOn(raster, "decodeFileImage");
    const read = vi.spyOn(filesystem, "read");
    onTestFinished(() => { decode.mockRestore(); read.mockRestore(); });
    const charges: number[] = [];
    expect(await runMagickCli(["-ping", "/large.gif", "-format", "%w %h", "info:"], { filesystem, cwd: "/", inputBudget: {
        check(total) { charges.push(total); if (total > 65536) throw new Error("input budget exceeded"); }
    } })).toEqual({ exitCode: 0, stdout: "4096 4096", stderr: "" });
    expect(decode).not.toHaveBeenCalled();
    expect(charges).toEqual([bytes.length]);
    expect(Math.max(...read.mock.calls.map(call => call[3]))).toBeLessThanOrEqual(16384);
    expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThan(bytes.length * 4 + 16384);
});
