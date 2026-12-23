import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runMagickCli, runMagickCliSync } from "./index.js";

// Independently authored Utah RLE, checked against ImageMagick 7.1.2-35.
const bytes = Buffer.from("52cc0000000003000200020308000000020005020a2846000201050214325000020205021e3c5a00010102000502ff0000000201050200ff0000020205020000ff000700", "hex");
const expected = Buffer.from("ff0000ff00ff00ff0000ffff0a141eff28323cff46505aff", "hex");
for (const input of ["input.rle", "RLE:input.rle", "rle:input.bin", "input.bin"]) {
    it(`reads Utah RGB planes and bottom-up rows through ${input}`, async () => {
        const files = new Map<string, Uint8Array>([["input.rle", bytes], ["input.bin", bytes]]);
        const identify = ["identify", "-format", "%m %w %h", input];
        expect(runMagickCliSync(identify, files)).toMatchObject({ exitCode: 0, stdout: "RLE 3 2", stderr: "" });
        const args = [input, "-depth", "8", "rgba:out.raw"];
        expect(runMagickCliSync(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(files.get("out.raw")!)).toEqual(expected);
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.rle", bytes); await writeFuseFile(filesystem, "/input.bin", bytes);
        expect(await runMagickCli(identify, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stdout: "RLE 3 2", stderr: "" });
        expect(await runMagickCli(args, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(await readFuseFile(filesystem, "/out.raw"))).toEqual(expected);
        expect(Buffer.from(await readFuseFile(filesystem, "/input.rle"))).toEqual(bytes);
    });
}

it("preserves existing output for malformed RLE and exhausted budgets", async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    const cases: [Uint8Array, string[]][] = [
        [bytes.subarray(0, -3), []],
        ...[[11, 4], [13, 1], [19, 255], [17, 3], [41, 2], [9, 255]].map(([at, value]): [Uint8Array, string[]] =>
            [bytes.map((byte, index) => index === at ? value! : byte), []]),
        [bytes, ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"]],
        [bytes, ["-limit", "time", "0"]]
    ];
    for (const [input, limits] of cases) {
        const files = new Map([["input.rle", input], ["out.raw", Uint8Array.of(42)]]);
        const args = [...limits, "RLE:input.rle", "-depth", "8", "rgba:out.raw"];
        expect(runMagickCliSync(args, files).exitCode).toBe(1);
        expect(files.get("out.raw")).toEqual(Uint8Array.of(42));
        await writeFuseFile(filesystem, "/input.rle", input);
        await writeFuseFile(filesystem, "/out.raw", Uint8Array.of(42));
        expect((await runMagickCli(args, { filesystem, cwd: "/" })).exitCode).toBe(1);
        expect(await readFuseFile(filesystem, "/out.raw")).toEqual(Uint8Array.of(42));
    }
});

it("reads even-width literal packets without consuming padding", async () => {
    const input = Uint8Array.from([0x52, 0xcc, 0, 0, 0, 0, 2, 0, 1, 0, 2, 3, 8, 0, 0, 0,
        2, 0, 5, 1, 10, 40, 2, 1, 5, 1, 20, 50, 2, 2, 5, 1, 30, 60, 7, 0]);
    const files = new Map([["in.rle", input]]);
    expect(runMagickCliSync(["in.rle", "-depth", "8", "rgba:out.raw"], files)).toMatchObject({ exitCode: 0, stderr: "" });
    expect(files.get("out.raw")).toEqual(Uint8Array.of(10, 20, 30, 255, 40, 50, 60, 255));
});
