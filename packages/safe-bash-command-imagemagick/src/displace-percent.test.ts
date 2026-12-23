import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runCompositeCli, runCompositeCliSync } from "./index.js";
import reference from "./displace-percent-cases.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI, 4x3 RGBA maps with varied source alpha.
// An omitted Y scale copies X after percentage scaling: 25% = 0.375x0.375.
for (const retained of [false, true])
for (const { depth, hex } of reference.cases)
it.each(["25%", "25x37.5%", "0.375x0.375"])(`Displace %s, depth=${depth}, retained=${retained}`, async geometry => {
    const files = new Map(Object.entries(reference.inputs).map(([path, input]) => [path, Buffer.from(input, "hex")]));
    const args = ["-displace", geometry, `/map${depth}.pam`, `/base${depth}.pam`,
        "-depth", String(depth), "-endian", "MSB", "rgba:/out.raw"];
    const filesystem = retained ? createMemoryFuseFileSystem() : undefined;
    if (filesystem) {
        onTestFinished(() => filesystem.destroy());
        for (const [path, input] of files) await writeFuseFile(filesystem, path, input);
    }
    const result = filesystem ? await runCompositeCli(args, { filesystem, cwd: "/" }) : runCompositeCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    const output = filesystem ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
    expect(Buffer.from(output).toString("hex")).toBe(hex);
});

// Recorded 7.1.2-38 first pixels distinguish the 2x2 map extent from the 4x3
// base extent. Compare the rest with absolute controls independently of clipping.
it.each([
    { geometry: "25x50%", absolute: "0.125x0.25", pixel: "1a2930d1" },
    { geometry: "25x50%!", absolute: "0.375x0.5", pixel: "26393d9c" },
])("Displace $geometry measures the correct image", ({ geometry, absolute, pixel }) => {
    const files = new Map<string, Uint8Array>([
        ["/base.pam", Buffer.from(reference.inputs["/base8.pam"], "hex")],
        ["/map.ppm", Buffer.from("P3\n2 2\n255\n255 255 255 255 255 255 255 255 255 255 255 255\n")],
    ]);
    let percentage: Uint8Array | undefined;
    for (const scale of [geometry, absolute]) {
        const result = runCompositeCliSync(["-displace", scale, "/map.ppm", "/base.pam", "-depth", "8", "rgba:/out.raw"], files);
        expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        const output = files.get("/out.raw")!;
        expect(Buffer.from(output.subarray(0, 4)).toString("hex")).toBe(pixel);
        if (percentage) expect(output).toEqual(percentage);
        else percentage = output.slice();
    }
});
