import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli, runMagickCliSync } from "./index.js";
import reference from "./sparse-color-numeric-cases.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 and -38 Q16-HDRI results agree byte for byte.
for (const retained of [false, true]) {
    for (const channel of ["R", "A", "RGB", "RGBA"] as const) {
        it.each(reference.cases)(`interpolates numeric ${channel} control points with $method (retained=${retained})`, async ({ method, expected }) => {
            const input = Buffer.from(reference.input, "hex");
            const files = new Map<string, Uint8Array>([["/in.pam", input]]);
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            if (retained) await writeFuseFile(filesystem, "/in.pam", input);
            const args = ["/in.pam", "-channel", channel, "-sparse-color", method, reference.points[channel], "+channel", "-depth", "8", "-write", "png32:/out.png", "rgba:/out.raw"];
            const result = retained
                ? await runMagickCli(args, { filesystem, cwd: "/" })
                : await runConvertCli(args, files);
            expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
            for (const path of ["/out.png", "/out.raw"]) {
                const output = retained ? await readFuseFile(filesystem, path) : files.get(path)!;
                const pixels = path.endsWith(".png") ? decodeImage(output).data : output;
                expect(Buffer.from(pixels).toString("hex")).toBe(expected[channel]);
            }
        });
    }
}

it.each([
    { points: "0,0 1 2,0 0", expected: "ff0000ffff0000ff000000ff" },
    { points: "0,0 0.5 2,0 0.25", expected: "800000ff800000ff400000ff" },
    { points: "0,0 red 2,0 black", expected: "ff0000ffff0000ff000000ff" },
])("accepts sparse control points through sync: $points", ({ points, expected }) => {
    const files = new Map<string, Uint8Array>();
    expect(runMagickCliSync(["-size", "3x1", "xc:black", "-channel", "R", "-sparse-color", "Voronoi", points, "+channel", "-depth", "8", "rgba:/out.raw"], files))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(expected);
});

it.each([
    { channel: "R", points: "0,0 1 2,0", error: "control points" },
    { channel: "RGB", points: "0,0 1,0", error: "channel component" },
    { channel: "RGBA", points: "0,0 1,0,0", error: "channel component" },
    { channel: "RGB", points: "0,0 1,red,0", error: "channel component" },
    { channel: "R", points: "0,0 Infinity", error: "channel component" },
    { channel: "R", points: "NaN,0 1", error: "coordinates" },
])("rejects invalid numeric $channel control points without replacing output: $points", ({ channel, points, error }) => {
    const keep = new TextEncoder().encode("KEEP");
    const files = new Map([["/out.raw", keep]]);
    const result = runMagickCliSync(["xc:black", "-channel", channel, "-sparse-color", "Voronoi", points, "rgba:/out.raw"], files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(error);
    expect(files.get("/out.raw")).toEqual(keep);
});

it("consumes numeric components in image channel order and retains Q16 precision", () => {
    const files = new Map<string, Uint8Array>();
    expect(runMagickCliSync(["xc:#123456", "-channel", "B,R", "-sparse-color", "Voronoi", "0,0 0.5,0.25", "+channel", "-depth", "16", "-endian", "MSB", "rgba:/out.raw"], files))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe("800034344000ffff");
});
