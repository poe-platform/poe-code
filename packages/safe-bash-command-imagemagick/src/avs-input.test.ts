import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Recorded with ImageMagick 7.1.2-35: explicit AVS input / RGBA output.
const bytes = Buffer.from("0000000200000002ffff00008000ff00000000ffff112233", "hex");
const expected = Buffer.from("ff0000ff00ff00800000ff00112233ff", "hex");
for (const input of ["input.avs", "avs:input.avs", "AVS:input.avs", "avs:input.bin"]) {
    it(`converts and identifies ${input} in a buffered map`, () => {
        const files = new Map([["input.avs", bytes], ["input.bin", bytes]]);
        expect(runIdentifyCliSync(["-format", "%m %w %h;", input], files)).toMatchObject({ exitCode: 0, stderr: "", stdout: "AVS 2 2;" });
        expect(runConvertCliSync([input, "-depth", "8", "out.png"], files)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(decodeImage(files.get("out.png")!).data)).toEqual(expected);
    });
    it(`converts and identifies ${input} in MemoryFuse`, async () => {
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.avs", bytes); await writeFuseFile(filesystem, "/input.bin", bytes);
        const retained = { filesystem, cwd: "/" };
        expect(await runIdentifyCli(["-format", "%m %w %h;", input], retained)).toMatchObject({ exitCode: 0, stderr: "", stdout: "AVS 2 2;" });
        expect(await runConvertCli([input, "-depth", "8", "/out.png"], retained)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(decodeImage(await readFuseFile(filesystem, "/out.png")).data)).toEqual(expected);
    });
}
it("preserves output on corrupt input or exhausted decoded storage", async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/out.png", Uint8Array.of(42));
    for (const input of [bytes.subarray(0, -1), bytes]) {
        await writeFuseFile(filesystem, "/input.avs", input);
        const args = input === bytes ? ["-limit", "memory", "0", "-limit", "disk", "0"] : [];
        expect(await runConvertCli([...args, "avs:input.avs", "/out.png"], { filesystem, cwd: "/" })).toMatchObject({ exitCode: 1 });
        expect(await readFuseFile(filesystem, "/out.png")).toEqual(Uint8Array.of(42));
    }
});

it("selects concatenated AVS frames through buffered and retained input", async () => {
    const second = Buffer.from("0000000100000001fe112233", "hex");
    const sequence = Buffer.concat([bytes, second]);
    const files = new Map([["input.avs", sequence], ["input.bin", sequence]]);
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.avs", sequence);
    await writeFuseFile(filesystem, "/input.bin", sequence);
    const args = ["-format", "%m %w %h;", "avs:input.bin"];
    expect(runIdentifyCliSync(args, files)).toMatchObject({ exitCode: 0, stdout: "AVS 2 2;AVS 1 1;", stderr: "" });
    expect(await runIdentifyCli(args, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stdout: "AVS 2 2;AVS 1 1;", stderr: "" });
    expect(runConvertCliSync(["input.avs[1]", "-depth", "8", "out.png"], files)).toMatchObject({ exitCode: 0, stderr: "" });
    expect([...decodeImage(files.get("out.png")!).data]).toEqual([17, 34, 51, 254]);
    expect(await runConvertCli(["avs:input.avs[1]", "-depth", "8", "/out.png"], { filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
    expect([...decodeImage(await readFuseFile(filesystem, "/out.png")).data]).toEqual([17, 34, 51, 254]);
});
