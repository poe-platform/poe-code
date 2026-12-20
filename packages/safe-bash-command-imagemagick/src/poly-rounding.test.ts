import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI agree on these RGBA8 bytes.
const pixels = [
    "000000ff2f0d61ff5e1ac2ff8d2723ff13471dff42547eff7161dfffa06e40ff268e3aff559b9bff84a8fcffb3b55dff",
    "3f1709ff6e246aff9d31cbffcc3e2cff525e26ff816b87ffb078e8ffdf8549ff65a543ff94b2a4ffc3bf05fff2cc66ff"
];
const mean = "200c05ff4f1966ff7e26c7ffad3328ff335322ff626083ff916de4ffc07a45ff469a3fff75a7a0ffa4b481ffd3c162ff";

for (const retained of [false, true])
it.each([
    { operation: ["-poly", "0.5,1 0.5,1"], expected: mean },
    { operation: ["-evaluate-sequence", "mean"], expected: mean },
    { operation: ["-poly", "1,1 0,1"], expected: pixels[0] }
])(`rounds full RGBA exports after $operation (retained=${retained})`, async ({ operation, expected }) => {
    const files = new Map(pixels.map((hex, index) => [`/${index}.pam`, Buffer.concat([
        Buffer.from("P7\nWIDTH 4\nHEIGHT 3\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
        Buffer.from(hex, "hex")
    ])]));
    const args = [...files.keys(), ...operation, "-depth", "8", "rgba:/out.raw"];
    let output: Uint8Array;
    if (retained) {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        const result = await runMagickCli(args, { filesystem, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        output = await readFuseFile(filesystem, "/out.raw");
    } else {
        const result = await runConvertCli(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        output = files.get("/out.raw")!;
    }
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});

it("retains fractional polynomial samples across storage blocks for later arithmetic", () => {
    const files = new Map<string, Uint8Array>();
    const result = runMagickCliSync(["-size", "513x1", "xc:#0d0d0d", "xc:#242424",
        "-poly", "0.5,1 0.5,1", "-evaluate", "Multiply", "2", "-depth", "8", "rgba:/out.raw"], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe("313131ff".repeat(513));
});
