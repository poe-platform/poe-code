import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";
import cases from "./fixtures/ycbcr-partition.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI, recorded twice. Read cases mount native planes
// independently of our writer so a matching reader/writer bug cannot pass.
describe.each(["buffered", "sync", "retained"] as const)("YCbCr partitions (%s)", mode => {
    it.each(cases)("$name", async fixture => {
        const files = new Map<string, Uint8Array>(Object.entries(fixture.files)
            .map(([path, hex]) => [path, Buffer.from(hex!, "hex")]));
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        if (mode === "retained") for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);

        const result = mode === "sync" ? runMagickCliSync(fixture.args, files)
            : await runMagickCli(fixture.args, mode === "buffered" ? files : { filesystem, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        const paths = mode === "retained"
            ? (await readFuseDirectory(filesystem, "/")).map(entry => `/${new TextDecoder().decode(entry.name)}`)
            : [...files.keys()];
        const expected = { ...fixture.files, ...fixture.outputs };
        expect(paths.sort()).toEqual(Object.keys(expected).sort());
        for (const [path, hex] of Object.entries(expected)) {
            const bytes = mode === "retained" ? await readFuseFile(filesystem, path) : files.get(path)!;
            expect(bytes.length, path).toBe(hex!.length / 2);
            expect(Buffer.from(bytes).toString("hex"), path).toBe(hex);
        }
    });
});

it.each(["read", "write"])("keeps large YCbCrA partition %s transfers bounded", async direction => {
    const fixture = cases.find(fixture => fixture.name === `${direction} ycbcra/16/part.bin`)!;
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    // Each 18,000-byte plane spans multiple input and output chunks.
    for (const [path, hex] of Object.entries(fixture.files)) {
        const bytes = direction === "write"
            ? Buffer.concat([Buffer.from("P7\nWIDTH 3\nHEIGHT 3000\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
                Buffer.from(hex!.slice(-96).repeat(1500), "hex")])
            : Buffer.from(hex!.repeat(1500), "hex");
        await writeFuseFile(filesystem, path, bytes);
    }
    const read = vi.spyOn(filesystem, "read"), writes: number[] = [];
    const publish = filesystem.publish!.bind(filesystem);
    vi.spyOn(filesystem, "publish").mockImplementation((parent, name, source, options) => publish(parent, name, (async function* () {
        for await (const chunk of source) { writes.push(chunk.length); yield chunk; }
    })(), options));
    const args = fixture.args.map(arg => arg === "3x2" ? "3x3000" : arg);
    expect(await runMagickCli(args, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
    expect(read.mock.calls.length).toBeGreaterThan(1);
    expect(writes.length).toBeGreaterThan(1);
    expect(Math.max(...read.mock.calls.map(call => call[3]))).toBeLessThanOrEqual(16384);
    expect(Math.max(...writes)).toBeLessThanOrEqual(16384);
    for (const [path, hex] of Object.entries(fixture.outputs)) {
        expect(Buffer.from(await readFuseFile(filesystem, path)).toString("hex"), path).toBe(hex!.repeat(1500));
    }
});

it.each([47, 48])("honors a %i-byte caller limit across all YCbCrA planes", async maxBytes => {
    const fixture = cases.find(fixture => fixture.name === "read ycbcra/16/part.bin")!;
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, hex] of Object.entries(fixture.files)) await writeFuseFile(filesystem, path, Buffer.from(hex!, "hex"));
    const keep = Buffer.from("KEEP"), charges: number[] = [];
    await writeFuseFile(filesystem, "/out.raw", keep);
    const failure = new Error("caller partition input budget");
    const running = runMagickCli(fixture.args, { filesystem, cwd: "/", inputBudget: {
        check(bytes) { charges.push(bytes); if (bytes > maxBytes) throw failure; }
    } });
    if (maxBytes === 47) {
        expect(await running).toMatchObject({ exitCode: 1, stderr: `magick: ${failure.message}\n` });
        expect(await readFuseFile(filesystem, "/out.raw")).toEqual(new Uint8Array(keep));
    } else {
        expect(await running).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(await readFuseFile(filesystem, "/out.raw")).toString("hex")).toBe(fixture.outputs["/out.raw"]);
    }
    expect(charges.at(-1)).toBe(48);
});
