import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

import fixture from "../../../tests/fixtures/media/mat-input.json" with { type: "json" };
const bytes = Buffer.from(fixture.input, "base64");
function checkPixels(data: Uint8Array) {
    for (const { x, y, rgba } of fixture.pixels) expect([...data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)]).toEqual(rgba);
}
for (const input of ["input.mat", "mat:input.mat", "MAT:input.mat", "mat:input.bin"]) {
    it(`converts and identifies ${input} in a buffered map`, () => {
        const files = new Map([["input.mat", bytes], ["input.bin", bytes]]);
        expect(runIdentifyCliSync(["-format", "%m %w %h;", input], files)).toMatchObject({ exitCode: 0, stderr: "", stdout: "MAT 64 64;" });
        expect(runConvertCliSync([input, "-depth", "8", "out.png"], files)).toMatchObject({ exitCode: 0, stderr: "" });
        checkPixels(decodeImage(files.get("out.png")!).data);
    });
    it(`converts and identifies ${input} in MemoryFuse`, async () => {
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.mat", bytes); await writeFuseFile(filesystem, "/input.bin", bytes);
        const retained = { filesystem, cwd: "/" };
        expect(await runIdentifyCli(["-format", "%m %w %h;", input], retained)).toMatchObject({ exitCode: 0, stderr: "", stdout: "MAT 64 64;" });
        expect(await runConvertCli([input, "-depth", "8", "/out.png"], retained)).toMatchObject({ exitCode: 0, stderr: "" });
        checkPixels(decodeImage(await readFuseFile(filesystem, "/out.png")).data);
    });
}
it("preserves output on corrupt input or exhausted decoded storage", async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/out.png", Uint8Array.of(42));
    for (const input of [bytes.subarray(0, -1), bytes]) {
        await writeFuseFile(filesystem, "/input.mat", input);
        const args = input === bytes ? ["-limit", "memory", "0", "-limit", "disk", "0"] : [];
        expect(await runConvertCli([...args, "mat:input.mat", "/out.png"], { filesystem, cwd: "/" })).toMatchObject({ exitCode: 1 });
        expect(await readFuseFile(filesystem, "/out.png")).toEqual(Uint8Array.of(42));
    }
});
