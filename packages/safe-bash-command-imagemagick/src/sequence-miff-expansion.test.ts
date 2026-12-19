import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runConvertCli, runConvertCliSync } from "./index.js";

// Independently encoded inputs; expected bytes are the per-channel reductions.
const redMiff = "aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTEgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1zUkdCIGNvbXByZXNzaW9uPU5vbmUKDAo6Gv8AAP8=";
const blueMiff = "aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTEgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1zUkdCIGNvbXByZXNzaW9uPU5vbmUKDAo6GgAA//8=";
const wideBlueMiff = "aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTIgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1zUkdCIGNvbXByZXNzaW9uPU5vbmUKDAo6GgAA//8AAP//";
const redPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
const wideBluePng = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGNgYPj/H4QBDfsD/Yde1YcAAAAASUVORK5CYII=";

for (const run of [runConvertCliSync, runConvertCli]) {
    it.each([
        { name: "mixed-size MIFF", inputs: [redMiff, wideBlueMiff], pixels: 2 },
        { name: "equal-size MIFF", inputs: [redMiff, blueMiff], pixels: 1 },
        { name: "mixed-size PNG", inputs: [redPng, wideBluePng], pixels: 2 },
    ])(`${run.name}: preserves $name pixels during sequence reduction`, async ({ inputs, pixels }) => {
        for (const [operator, expected] of [
            ["Mean", [128, 0, 128, 255]],
            ["Min", [0, 0, 0, 255]],
            ["Max", [255, 0, 255, 255]],
        ] as const) {
            const files = new Map(inputs.map((bytes, index) => [`/${index}`, Buffer.from(bytes, "base64")]));
            const result = await run(["/0", "/1", "-evaluate-sequence", operator, "-depth", "8", "rgba:/out"], files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            expect(Array.from(files.get("/out")!), operator).toEqual(Array.from({ length: pixels }, () => expected).flat());
        }
    });

    for (const method of ["Edge", "Tile"]) {
        it.each(["Mean", "Min", "Max"])(`${run.name}: extends patterned MIFF with ${method} before %s`, async operator => {
            const colors = [[20, 40, 60, 64], [80, 100, 120, 128], [140, 160, 180, 192], [200, 220, 240, 255]];
            const files = new Map<string, Uint8Array>();
            for (const [path, size, pixels] of [
                ["/small.miff", 2, colors.flat()],
                ["/large.miff", 3, Array.from({ length: 9 }, () => [100, 80, 60, 200]).flat()],
            ] as const) {
                const header = new TextEncoder().encode(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=${size} rows=${size} depth=8\ncolorspace=sRGB compression=None\n\f\n:\x1a`);
                files.set(path, Uint8Array.from([...header, ...pixels]));
            }
            const result = await run(["/small.miff", "/large.miff", "-virtual-pixel", method, "-evaluate-sequence", operator, "-depth", "8", "rgba:/out"], files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const indices = method === "Edge" ? [0, 1, 1, 2, 3, 3, 2, 3, 3] : [0, 1, 0, 2, 3, 2, 0, 1, 0];
            expect(Array.from(files.get("/out")!)).toEqual(indices.flatMap(index => colors[index]!.map((value, channel) => {
                const other = [100, 80, 60, 200][channel]!;
                return operator === "Mean" ? Math.round((value + other) / 2) : operator === "Min" ? Math.min(value, other) : Math.max(value, other);
            })));
        });
    }
}

it("preserves smaller MIFF pixels through retained sequence expansion", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/red.miff", Buffer.from(redMiff, "base64"));
    await writeFuseFile(filesystem, "/blue.miff", Buffer.from(wideBlueMiff, "base64"));
    const result = await runConvertCli(["/red.miff", "/blue.miff", "-evaluate-sequence", "Mean", "-depth", "8", "rgba:/out"], { filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Array.from(await readFuseFile(filesystem, "/out"))).toEqual([128, 0, 128, 255, 128, 0, 128, 255]);
});
