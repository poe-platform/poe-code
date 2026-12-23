import { gunzipSync } from "node:zlib";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { createCommandArguments } from "safe-bash-contracts/command";
import fixture from "./fixtures/vid.json" with { type: "json" };
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const route of ["sync", "map", "retained"] as const) {
    it(`${route}: writes the native VID canvas, pixels and image directory to the resolved filename`, async () => {
        const files = new Map(Object.entries(fixture.inputs).map(([path, hex]) => [path.slice(1), Uint8Array.from(Buffer.from(hex, "hex"))]));
        files.set("/local.ttf", Uint8Array.from(Buffer.from(fixture.font, "base64")));
        const args = ["tile-a.pam", "tile-b.pam", "-font", "/local.ttf", "-pointsize", "8", "-geometry", "6x6+1+1", "VID:/out.vid"];
        let bytes: Uint8Array;
        if (route === "retained") {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            for (const [path, data] of files) await writeFuseFile(fs, path.startsWith("/") ? path : `/${path}`, data);
            expect(await runMagickCli(args, { filesystem: fs, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
            bytes = await readFuseFile(fs, "/out.vid");
            expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["local.ttf", "out.vid", "tile-a.pam", "tile-b.pam"]);
        } else {
            expect(route === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
            expect([...files.keys()]).toEqual(["tile-a.pam", "tile-b.pam", "/local.ttf", "/out.vid"]);
            bytes = files.get("/out.vid")!;
        }
        expect(readImageMetadata(bytes)).toMatchObject({ format: "miff", width: 256, height: 168 });
        const image = decodeImage(bytes);
        expect(image.montage).toEqual({ geometry: "128x168+0+0", directory: ["tile-a.pam", "tile-b.pam"] });
        const expected = gunzipSync(Buffer.from(fixture.rgbaGzip, "base64"));
        expect(image.data.length).toBe(expected.length);
        expect(image.data.every((value, index) => value === expected[index])).toBe(true);
    });
}

it("publishes VID through the command's streaming filesystem route", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, hex] of Object.entries(fixture.inputs)) await writeFuseFile(filesystem, path, Buffer.from(hex, "hex"));
    await writeFuseFile(filesystem, "/local.ttf", Buffer.from(fixture.font, "base64"));
    const argumentValues = createCommandArguments(["/tile-a.pam", "/tile-b.pam", "-font", "/local.ttf", "-pointsize", "8", "VID:/out.vid"]);
    let stderr = "";
    const result = await createMagickCommand().execute({
        command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() { throw new Error("unexpected stdout"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode).toBe(0);
    expect(stderr).toBe("");
    expect(readImageMetadata(await readFuseFile(filesystem, "/out.vid"))).toMatchObject({ format: "miff", width: 256, height: 168 });
});

for (const retained of [false, true]) {
    it(`retained=${retained}: thumbnails larger images without consuming the source pixels`, async () => {
        const header = new TextEncoder().encode("P6\n160 2\n255\n");
        const pixels = Uint8Array.from({ length: 160 * 2 * 3 }, (_, index) => index < 160 * 3 ? index % 3 === 0 ? 255 : 0 : index % 3 === 2 ? 255 : 0);
        const files = new Map([["/large.ppm", Uint8Array.from([...header, ...pixels])]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/large.ppm", files.get("/large.ppm")!);
        const args = ["/large.ppm", "-write", "VID:/large.vid", "/source.pam"];
        const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : runMagickCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const source = decodeImage(retained ? await readFuseFile(fs, "/source.pam") : files.get("/source.pam")!);
        expect(source).toMatchObject({ width: 160, height: 2 });
        expect([...source.data.slice(0, 4)]).toEqual([255, 0, 0, 255]);
        expect([...source.data.slice(-4)]).toEqual([0, 0, 255, 255]);
        const sheet = decodeImage(retained ? await readFuseFile(fs, "/large.vid") : files.get("/large.vid")!);
        expect(sheet.width).toBe(128);
        expect(sheet.montage?.directory).toEqual(["/large.ppm"]);
    });

    it.each(["/sheet.vid", "vId:/sheet.png", "VID:-"])(`retained=${retained}: resolves %s and preserves transformed inputs after an intermediate write`, async target => {
        const files = new Map(Object.entries(fixture.inputs).map(([path, hex]) => [path, Uint8Array.from(Buffer.from(hex, "hex"))]));
        files.set("/local.ttf", Uint8Array.from(Buffer.from(fixture.font, "base64")));
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const args = ["/tile-b.pam", "/tile-a.pam", "-resize", "2x2!", "-font", "/local.ttf", "-pointsize", "8", "-write", target, "+append", "/original.pam"];
        const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : runMagickCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const path = target === "/sheet.vid" ? target : "/sheet.png";
        const output = target === "VID:-" ? result.stdoutBytes! : retained ? await readFuseFile(fs, path) : files.get(path)!;
        const sheet = decodeImage(output);
        expect(sheet).toMatchObject({ width: 256, height: 168, format: target.endsWith(".png") ? "png" : "miff" });
        if (sheet.format === "miff") expect(sheet.montage?.directory).toEqual(["/tile-b.pam", "/tile-a.pam"]);
        const original = decodeImage(retained ? await readFuseFile(fs, "/original.pam") : files.get("/original.pam")!);
        const control = new Map(Object.entries(fixture.inputs).map(([path, hex]) => [path, Uint8Array.from(Buffer.from(hex, "hex"))]));
        expect(runMagickCliSync(["/tile-b.pam", "/tile-a.pam", "-resize", "2x2!", "+append", "/control.pam"], control).exitCode).toBe(0);
        expect(original.data).toEqual(decodeImage(control.get("/control.pam")!).data);
        expect([...sheet.data.slice((62 * 256 + 63) * 4, (62 * 256 + 63) * 4 + 3)]).not.toEqual([255, 255, 255]);
    });

    it.each([
        ["-limit", "width", "128"],
        ["-limit", "height", "128"],
        ["-limit", "memory", "16KiB", "-limit", "disk", "0"],
        ["-limit", "list-length", "1"],
        ["-limit", "time", "0"],
        ["-pointsize", "1000000"],
        ["-font", "/missing.ttf"]
    ])(`retained=${retained}: rejects resource or font failures before replacing output: %j`, async (...options) => {
        const files = new Map(Object.entries(fixture.inputs).map(([path, hex]) => [path, Uint8Array.from(Buffer.from(hex, "hex"))]));
        files.set("/local.ttf", Uint8Array.from(Buffer.from(fixture.font, "base64")));
        files.set("/out.vid", new TextEncoder().encode("keep"));
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const args = ["-font", "/local.ttf", "-pointsize", "8", ...options, "/tile-a.pam", "/tile-b.pam", "VID:/out.vid"];
        const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : runMagickCliSync(args, files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toMatch(/limit|font/);
        expect(new TextDecoder().decode(retained ? await readFuseFile(fs, "/out.vid") : files.get("/out.vid"))).toBe("keep");
        expect([...files.keys()].some(path => path.startsWith("VID:"))).toBe(false);
    });
}
