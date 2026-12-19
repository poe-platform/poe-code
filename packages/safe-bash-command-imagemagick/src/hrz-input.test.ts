import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";
// Recorded with @imagemagick/magick-wasm 0.0.47, explicit HRZ input / RGBA output.
const expectedHash = "836aea5550becee48803ebb31a4ab086cc888f951ad0dfc7609894c243c89e66";

const bytes = Uint8Array.from({ length: 256 * 240 * 3 }, (_, i) => (i * 13 + Math.floor(i / 768) * 7) % 256);
for (const input of ["input.hrz", "hrz:input.hrz", "HRZ:input.hrz", "hrz:input.bin"]) {
    it(`converts and identifies ${input} in a buffered map`, () => {
        const files = new Map([["input.hrz", bytes], ["input.bin", bytes]]);
        expect(runIdentifyCliSync(["-format", "%m %w %h;", input], files)).toMatchObject({ exitCode: 0, stderr: "", stdout: "HRZ 256 240;" });
        expect(runConvertCliSync([input, "-depth", "8", "out.png"], files)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(createHash("sha256").update(decodeImage(files.get("out.png")!).data).digest("hex")).toBe(expectedHash);
    });
    it(`converts and identifies ${input} in MemoryFuse`, async () => {
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.hrz", bytes); await writeFuseFile(filesystem, "/input.bin", bytes);
        const retained = { filesystem, cwd: "/" };
        expect(await runIdentifyCli(["-format", "%m %w %h;", input], retained)).toMatchObject({ exitCode: 0, stderr: "", stdout: "HRZ 256 240;" });
        expect(await runConvertCli([input, "-depth", "8", "/out.png"], retained)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(createHash("sha256").update(decodeImage(await readFuseFile(filesystem, "/out.png")).data).digest("hex")).toBe(expectedHash);
    });
}
it("preserves output on truncated HRZ or exhausted decoded storage", async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/out.png", Uint8Array.of(42));
    for (const input of [bytes.subarray(0, -1), bytes]) {
        await writeFuseFile(filesystem, "/input.hrz", input);
        const args = input === bytes ? ["-limit", "memory", "0", "-limit", "disk", "0"] : [];
        expect(await runConvertCli([...args, "hrz:input.hrz", "/out.png"], { filesystem, cwd: "/" })).toMatchObject({ exitCode: 1 });
        expect(await readFuseFile(filesystem, "/out.png")).toEqual(Uint8Array.of(42));
    }
});
