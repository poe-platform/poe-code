import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli } from "./index.js";

const pixels = [32, 96, 160, 0, 192, 64, 16, 64, 80, 112, 176, 192, 240, 32, 128, 255];
// ImageMagick 7.1.2-36 Q16-HDRI, -virtual-pixel mirror -depth 8 rgba:-.
const filtered = {
    Convolve: [192, 64, 16, 16, 125, 93, 112, 80, 146, 79, 150, 168, 222, 41, 133, 215],
    Correlate: [192, 64, 16, 8, 144, 85, 85, 56, 128, 89, 148, 144, 203, 51, 139, 207],
};
const identity = [0, 0, 0, 0, ...pixels.slice(4)];

for (const retained of [false, true])
for (const method of ["Convolve", "Correlate"] as const)
for (const [kernel, expected] of [["3x1:0.25,0.5,0.125", filtered[method]], ["1x1:1", identity]] as const)
for (const [channel, selected] of [["R", [0]], ["A", [3]], ["RGBA", [0, 1, 2, 3]]] as const)
it(`honors ${method} ${channel} channels with ${kernel} (retained=${retained})`, async () => {
    const input = Buffer.concat([
        Buffer.from("P7\nWIDTH 4\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
        Buffer.from(pixels),
    ]);
    const original = [...input];
    const files = new Map<string, Uint8Array>([["/in.pam", input]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.pam", input);
    const result = await runConvertCli([
        "/in.pam", "-channel", channel, "-virtual-pixel", "mirror",
        "-morphology", method, kernel, "+channel", "-depth", "8", "rgba:/out.raw",
    ], retained ? { filesystem: fs, cwd: "/" } : files);

    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const output = retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
    expect([...output]).toEqual(pixels.map((value, index) =>
        selected.some(channel => channel === index % 4) ? expected[index] : value));
    const unchanged = retained ? await readFuseFile(fs, "/in.pam") : files.get("/in.pam")!;
    expect([...unchanged]).toEqual(original);
});
