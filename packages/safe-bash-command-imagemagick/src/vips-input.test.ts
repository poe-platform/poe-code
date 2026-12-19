import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Compact 3x2 selection from a big-endian VIPS RGBA fixture. Pixels recorded with
// the independent ImageMagick WASM decoder, including low-alpha pixels.
const bytes = new Uint8Array(Buffer.from("CPKmtgAAAAMAAAACAAAABAAAAAAAAAAAAAAAAAAAABY/gAAAP4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEJAwEOMkoSoSnjq/TgvAFeQjpWwclDzQ==", "base64"));
const expected = [1, 9, 3, 1, 14, 50, 74, 18, 161, 41, 227, 171, 244, 224, 188, 1, 94, 66, 58, 86, 193, 201, 67, 205];

for (const input of ["input.vips", "vips:input.vips"]) {
    it(`converts and identifies ${input} in a buffered map`, () => {
        const files = new Map([["input.vips", bytes]]);
        expect(runIdentifyCliSync(["-format", "%m %w %h;", input], files)).toMatchObject({ exitCode: 0, stderr: "", stdout: "VIPS 3 2;" });
        expect(runConvertCliSync([input, "-depth", "8", "out.png"], files)).toMatchObject({ exitCode: 0, stderr: "" });
        expect([...decodeImage(files.get("out.png")!).data]).toEqual(expected);
    });

    it(`converts and identifies ${input} in MemoryFuse`, async () => {
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.vips", bytes);
        const retained = { filesystem, cwd: "/" };
        expect(await runIdentifyCli(["-format", "%m %w %h;", input], retained)).toMatchObject({ exitCode: 0, stderr: "", stdout: "VIPS 3 2;" });
        expect(await runConvertCli([input, "-depth", "8", "/out.png"], retained)).toMatchObject({ exitCode: 0, stderr: "" });
        expect([...decodeImage(await readFuseFile(filesystem, "/out.png")).data]).toEqual(expected);
    });
}

it("leaves existing output intact when VIPS samples are truncated", async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.vips", bytes.subarray(0, -1));
    await writeFuseFile(filesystem, "/out.png", Uint8Array.of(42));
    expect(await runConvertCli(["vips:input.vips", "-depth", "8", "/out.png"], { filesystem, cwd: "/" })).toMatchObject({ exitCode: 1 });
    expect(await readFuseFile(filesystem, "/out.png")).toEqual(Uint8Array.of(42));
});
