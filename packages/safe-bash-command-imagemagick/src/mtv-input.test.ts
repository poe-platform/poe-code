import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Recorded with ImageMagick 7.1.2-35: MTV input / RGB output, recorded 8x3 chart.
const bytes = Buffer.from("3820330affffff000000000000ffffff000000000000ffffff000000000000000000ffffff000000000000ffffff000000000000000000ffffff000000000000ffffff000000000000ffffff", "hex");
const expected = Buffer.from("ffffffff000000ff000000ffffffffff000000ff000000ffffffffff000000ff000000ff000000ffffffffff000000ff000000ffffffffff000000ff000000ff000000ffffffffff000000ff000000ffffffffff000000ff000000ffffffffff", "hex");
for (const input of ["input.mtv", "mtv:input.mtv", "MTV:input.mtv", "mtv:input.bin"]) {
    it(`converts and identifies ${input} in a buffered map`, () => {
        const files = new Map([["input.mtv", bytes], ["input.bin", bytes]]);
        expect(runIdentifyCliSync(["-format", "%m %w %h;", input], files)).toMatchObject({ exitCode: 0, stderr: "", stdout: "MTV 8 3;" });
        expect(runConvertCliSync([input, "-depth", "8", "out.png"], files)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(decodeImage(files.get("out.png")!).data)).toEqual(expected);
    });
    it(`converts and identifies ${input} in MemoryFuse`, async () => {
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.mtv", bytes); await writeFuseFile(filesystem, "/input.bin", bytes);
        const retained = { filesystem, cwd: "/" };
        expect(await runIdentifyCli(["-format", "%m %w %h;", input], retained)).toMatchObject({ exitCode: 0, stderr: "", stdout: "MTV 8 3;" });
        expect(await runConvertCli([input, "-depth", "8", "/out.png"], retained)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(decodeImage(await readFuseFile(filesystem, "/out.png")).data)).toEqual(expected);
    });
}
it("preserves output on corrupt input or exhausted decoded storage", async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/out.png", Uint8Array.of(42));
    for (const input of [bytes.subarray(0, -1), bytes]) {
        await writeFuseFile(filesystem, "/input.mtv", input);
        const args = input === bytes ? ["-limit", "memory", "0", "-limit", "disk", "0"] : [];
        expect(await runConvertCli([...args, "mtv:input.mtv", "/out.png"], { filesystem, cwd: "/" })).toMatchObject({ exitCode: 1 });
        expect(await readFuseFile(filesystem, "/out.png")).toEqual(Uint8Array.of(42));
    }
});

it("identifies concatenated MTV frames and converts a selected frame", async () => {
    const sequence = Buffer.concat([bytes, Buffer.from("1 1\n"), Buffer.from([10, 32, 13])]);
    const files = new Map([["frames.bin", sequence]]);
    const identify = ["-format", "%m %w %h;", "mtv:frames.bin"];
    expect(runIdentifyCliSync(identify, files)).toMatchObject({ exitCode: 0, stderr: "", stdout: "MTV 8 3;MTV 1 1;" });
    expect(runConvertCliSync(["mtv:frames.bin[1]", "out.png"], files)).toMatchObject({ exitCode: 0, stderr: "" });
    expect([...decodeImage(files.get("out.png")!).data]).toEqual([10, 32, 13, 255]);
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/frames.bin", sequence);
    const retained = { filesystem, cwd: "/" };
    expect(await runIdentifyCli(identify, retained)).toMatchObject({ exitCode: 0, stderr: "", stdout: "MTV 8 3;MTV 1 1;" });
    expect(await runConvertCli(["mtv:frames.bin[1]", "out.png"], retained)).toMatchObject({ exitCode: 0, stderr: "" });
    expect([...decodeImage(await readFuseFile(filesystem, "/out.png")).data]).toEqual([10, 32, 13, 255]);
});
