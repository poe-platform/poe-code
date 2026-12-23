import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync } from "./index.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI STRIMG output for 2x2 PGM inputs.
const expected = Uint8Array.of(0, 65, 128, 255);
const fixtures = [
    { depth: 8, hex: "50350a3220320a3235350a004180ff" },
    { depth: 16, hex: "50350a3220320a36353533350a000041418080ffff" }
];

for (const retained of [false, true]) {
    for (const fixture of fixtures) {
        it(`writes headerless STRIMG bytes from gray${fixture.depth}, retained=${retained}`, async () => {
            const input = Uint8Array.from(Buffer.from(fixture.hex, "hex"));
            const files = new Map([["/in.png", input]]);
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/in.png", input);
            const backend = retained ? { filesystem, cwd: "/" } : files;
            const result = await runConvertCli(["/in.png", "STRIMG:/out.raw"], backend);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            expect(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")).toEqual(expected);
            const names = retained ? (await readFuseDirectory(filesystem, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)) : [...files.keys()];
            expect(names.sort()).toEqual(["/in.png", "/out.raw"]);
            const control = await runConvertCli(["/in.png", "-depth", "8", "gray:-"], backend);
            expect(control).toMatchObject({ exitCode: 0, stderr: "", stdoutBytes: expected });
        });
    }
    for (const limits of [["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], ["-limit", "time", "0"]]) {
        it(`preserves the destination when STRIMG exceeds ${limits[1]}, retained=${retained}`, async () => {
            const input = Uint8Array.from(Buffer.from(fixtures[0]!.hex, "hex"));
            const original = Uint8Array.of(42);
            const files = new Map([["/in.png", input], ["/out.raw", original]]);
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/in.png", input);
            await writeFuseFile(filesystem, "/out.raw", original);
            const result = await runConvertCli([...limits, "/in.png", "STRIMG:/out.raw"], retained ? { filesystem, cwd: "/" } : files);
            expect(result.exitCode).toBe(1);
            expect(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")).toEqual(original);
        });
    }
}

it("writes STRIMG as 8-bit bytes through the synchronous SDK regardless of requested depth", () => {
    const files = new Map([["/in.png", Uint8Array.from(Buffer.from(fixtures[1]!.hex, "hex"))]]);
    expect(runConvertCliSync(["/in.png", "-depth", "16", "strimg:-"], files))
        .toMatchObject({ exitCode: 0, stderr: "", stdoutBytes: expected });
});
