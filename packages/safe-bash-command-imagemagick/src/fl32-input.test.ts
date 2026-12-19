import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Representative pixels independently decoded with @imagemagick/magick-wasm 0.0.47.
const expected = [1, 9, 3, 1, 14, 50, 74, 18, 161, 41, 227, 35, 52, 32, 124, 52, 1, 9, 3, 137, 161, 41, 227, 171];
const bytes = new Uint8Array(16 + expected.length * 4), view = new DataView(bytes.buffer);
bytes.set([70, 76, 51, 50]);
view.setUint32(4, 2, true); view.setUint32(8, 3, true); view.setUint32(12, 4, true);
expected.forEach((value, i) => view.setFloat32(16 + i * 4, value / 255, true));

for (const input of ["input.fl32", "fl32:input.fl32"]) {
    it(`converts and identifies ${input} in a buffered map`, () => {
        const files = new Map([["input.fl32", bytes]]);
        expect(runIdentifyCliSync(["-format", "%m %w %h;", input], files)).toMatchObject({ exitCode: 0, stderr: "", stdout: "FL32 3 2;" });
        expect(runConvertCliSync([input, "-depth", "8", "out.png"], files)).toMatchObject({ exitCode: 0, stderr: "" });
        expect([...decodeImage(files.get("out.png")!).data]).toEqual(expected);
    });

    it(`converts and identifies ${input} in MemoryFuse`, async () => {
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.fl32", bytes);
        const retained = { filesystem, cwd: "/" };
        expect(await runIdentifyCli(["-format", "%m %w %h;", input], retained)).toMatchObject({ exitCode: 0, stderr: "", stdout: "FL32 3 2;" });
        expect(await runConvertCli([input, "-depth", "8", "/out.png"], retained)).toMatchObject({ exitCode: 0, stderr: "" });
        expect([...decodeImage(await readFuseFile(filesystem, "/out.png")).data]).toEqual(expected);
    });
}

it("leaves existing output intact when FL32 samples are truncated", async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.fl32", bytes.subarray(0, -1));
    await writeFuseFile(filesystem, "/out.png", Uint8Array.of(42));
    expect(await runConvertCli(["fl32:input.fl32", "-depth", "8", "/out.png"], { filesystem, cwd: "/" })).toMatchObject({ exitCode: 1 });
    expect(await readFuseFile(filesystem, "/out.png")).toEqual(Uint8Array.of(42));
});
