import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";
import fixture from "../../../tests/fixtures/media/dxt5-input.json" with { type: "json" };

const bytes = Buffer.from(fixture.input, "base64");
function checkPixels(data: Uint8Array) {
    for (const { x, y, rgba } of fixture.pixels) expect([...data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)]).toEqual(rgba);
}
for (const input of ["input.dds", "dds:input.dds", "input.dxt5", "dxt5:input.dxt5", "DXT5:input.bin"]) {
    const format = input.toLowerCase().startsWith("dxt5:") || input === "input.dxt5" ? "DXT5" : "DDS";
    it(`converts and identifies DXT5 ${input} in a buffered map`, () => {
        const files = new Map([["input.dds", bytes], ["input.dxt5", bytes], ["input.bin", bytes]]);
        expect(runIdentifyCliSync(["-format", "%m %w %h;", input], files)).toMatchObject({ exitCode: 0, stderr: "", stdout: `${format} 64 64;` });
        expect(runConvertCliSync([input, "-format", "%m %w %h;", "info:"], files)).toMatchObject({ exitCode: 0, stderr: "", stdout: `${format} 64 64;` });
        expect(runConvertCliSync([input, "-depth", "8", "out.png"], files)).toMatchObject({ exitCode: 0, stderr: "" });
        checkPixels(decodeImage(files.get("out.png")!).data);
    });
    it(`converts and identifies DXT5 ${input} in MemoryFuse`, async () => {
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        for (const name of ["input.dds", "input.dxt5", "input.bin"]) await writeFuseFile(filesystem, `/${name}`, bytes);
        const retained = { filesystem, cwd: "/" };
        expect(await runIdentifyCli(["-format", "%m %w %h;", input], retained)).toMatchObject({ exitCode: 0, stderr: "", stdout: `${format} 64 64;` });
        expect(await runConvertCli([input, "-format", "%m %w %h;", "info:"], retained)).toMatchObject({ exitCode: 0, stderr: "", stdout: `${format} 64 64;` });
        expect(await runConvertCli([input, "-depth", "8", "/out.png"], retained)).toMatchObject({ exitCode: 0, stderr: "" });
        checkPixels(decodeImage(await readFuseFile(filesystem, "/out.png")).data);
    });
}
it("preserves output when DXT5 input is truncated or decoded storage is exhausted", async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/out.png", Uint8Array.of(42));
    for (const input of [bytes.subarray(0, 128 + 4096 - 1), bytes]) {
        await writeFuseFile(filesystem, "/input.dds", input);
        const limits = input === bytes ? ["-limit", "memory", "0", "-limit", "disk", "0"] : [];
        expect(await runConvertCli([...limits, "dds:input.dds", "/out.png"], { filesystem, cwd: "/" })).toMatchObject({ exitCode: 1 });
        expect(await readFuseFile(filesystem, "/out.png")).toEqual(Uint8Array.of(42));
    }
});
it("does not silently encode uncompressed DDS when DXT5 output is requested", () => {
    const files = new Map([["input.dds", bytes]]);
    expect(runConvertCliSync(["input.dds", "dxt5:out.dds"], files)).toMatchObject({ exitCode: 1 });
    expect(files.has("out.dds")).toBe(false);
});
