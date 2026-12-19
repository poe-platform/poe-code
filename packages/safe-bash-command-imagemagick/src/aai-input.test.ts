import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Recorded with @imagemagick/magick-wasm 0.0.47, explicit AAI input / RGBA output.
const bytes = Buffer.from("0300000002000000030901014a320e12915b1b23d88428001fad35fe66d642ff", "hex");
const expected = Buffer.from("010903ff0e324aff1b5b91ff2884d8ff35ad1fff42d666ff", "hex");
for (const input of ["input.aai", "aai:input.aai", "AAI:input.aai", "aai:input.bin"]) {
    it(`converts and identifies ${input} in a buffered map`, () => {
        const files = new Map([["input.aai", bytes], ["input.bin", bytes]]);
        expect(runIdentifyCliSync(["-format", "%m %w %h;", input], files)).toMatchObject({ exitCode: 0, stderr: "", stdout: "AAI 3 2;" });
        expect(runConvertCliSync([input, "-depth", "8", "out.png"], files)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(decodeImage(files.get("out.png")!).data)).toEqual(expected);
    });
    it(`converts and identifies ${input} in MemoryFuse`, async () => {
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.aai", bytes); await writeFuseFile(filesystem, "/input.bin", bytes);
        const retained = { filesystem, cwd: "/" };
        expect(await runIdentifyCli(["-format", "%m %w %h;", input], retained)).toMatchObject({ exitCode: 0, stderr: "", stdout: "AAI 3 2;" });
        expect(await runConvertCli([input, "-depth", "8", "/out.png"], retained)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(decodeImage(await readFuseFile(filesystem, "/out.png")).data)).toEqual(expected);
    });
}
it("preserves output on corrupt input or exhausted decoded storage", async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/out.png", Uint8Array.of(42));
    for (const input of [bytes.subarray(0, -1), bytes]) {
        await writeFuseFile(filesystem, "/input.aai", input);
        const args = input === bytes ? ["-limit", "memory", "0", "-limit", "disk", "0"] : [];
        expect(await runConvertCli([...args, "aai:input.aai", "/out.png"], { filesystem, cwd: "/" })).toMatchObject({ exitCode: 1 });
        expect(await readFuseFile(filesystem, "/out.png")).toEqual(Uint8Array.of(42));
    }
});

it("selects concatenated frames in conversion and identify", async () => {
    const pair = Buffer.concat([bytes, Buffer.from("0100000001000000332211fe", "hex")]);
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/pair.aai", pair);
    const files = new Map([["/pair.aai", pair]]);
    for (const input of [files, { filesystem, cwd: "/" }]) {
        expect(await runIdentifyCli(["-format", "%m %w %h;", "aai:/pair.aai[1]"], input)).toMatchObject({ exitCode: 0, stderr: "", stdout: "AAI 1 1;" });
        expect(await runConvertCli(["aai:/pair.aai[1]", "-depth", "8", "/out.png"], input)).toMatchObject({ exitCode: 0, stderr: "" });
        const output = input === files ? files.get("/out.png")! : await readFuseFile(filesystem, "/out.png");
        expect([...decodeImage(output).data]).toEqual([17, 34, 51, 255]);
    }
});
