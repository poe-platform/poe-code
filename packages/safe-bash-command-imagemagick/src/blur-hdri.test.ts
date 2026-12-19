import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";
import unsharp from "./unsharp-hdri-cases.json" with { type: "json" };
import blur from "./blur-hdri-cases.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-38 Q16-HDRI WASM outputs, including CMYK,
// zero amount, opaque/default-channel controls and the 2x2 reductions.
// These Q16 rounding boundaries were separately identified in the reference
// recording. Assert their exact sample positions and values; every other sample
// must match the oracle exactly (no blanket tolerance).
const roundingBoundaries: Record<string, number[][]> = {
    "sRGB/binary/3x2/0x1.5+1.5+0.1/16/default": [[20, 60212, 60211]],
    "Gray/binary/3x2/0x1.5+1.5+0.1/16/default": [[10, 60212, 60211]],
    "CMYK/opaque/5x3/1x0.7+0.5+0/16/default": [[6, 25562, 25561], [10, 19394, 19393]],
    "CMYK/opaque/5x3/1x0.7+0.5+0/16/RGB": [[6, 25562, 25561], [10, 19394, 19393]],
    "CMYK/binary/3x2/2x1+1+0.05/16/default": [[2, 13059, 13058]],
    "CMYK/binary/3x2/0x1.5+1.5+0.1/16/default": [[25, 60212, 60211]]
};
for (const retained of [false, true]) {
    it.each(Object.entries(unsharp.outputs))(`preserves unsharp HDRI samples: %s (retained=${retained})`, async (name, expected) => {
        const [space, alpha, size, geometry, depth, channel] = name.split("/");
        const fixture = unsharp.inputs[`${space}/${alpha}/${size}` as keyof typeof unsharp.inputs];
        const format = space === "CMYK" ? "cmyka" : space === "Gray" ? "graya" : "rgba";
        const args = ["/in.miff", ...(channel === "default" ? [] : ["-channel", channel!]),
            "-unsharp", geometry!, "-depth", depth!, "-endian", "MSB", "-write", `${format}:/out`, "-format", "%wx%h", "info:/meta"];
        const files = new Map([["/in.miff", Buffer.from(fixture, "base64")]]);
        const filesystem = createMemoryFuseFileSystem();
        try {
            if (retained) await writeFuseFile(filesystem, "/in.miff", files.get("/in.miff")!);
            const result = retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : runMagickCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            const output = retained ? await readFuseFile(filesystem, "/out") : files.get("/out")!;
            const actual = Buffer.from(output), reference = Buffer.from(expected, "hex");
            expect(actual.length).toBe(reference.length);
            if (depth === "16") {
                const differences = [];
                for (let offset = 0; offset < actual.length; offset += 2) {
                    const wanted = reference.readUInt16BE(offset), received = actual.readUInt16BE(offset);
                    if (received !== wanted) differences.push([offset / 2, wanted, received]);
                }
                expect(differences).toEqual(roundingBoundaries[name] ?? []);
            } else expect(actual).toEqual(reference);
            const metadata = retained ? await readFuseFile(filesystem, "/meta") : files.get("/meta")!;
            expect(Buffer.from(metadata).toString()).toBe(size);
        } finally {
            await filesystem.destroy();
        }
    });

    // Recorded ImageMagick 7.1.2-35 Q16-HDRI outputs for 16-bit PAM inputs.
    it.each(blur.cases)(`preserves Q16 blur input and working samples: $name (retained=${retained})`, async ({ size, args, expected }) => {
        const input = Buffer.from(blur.inputs[size as keyof typeof blur.inputs], "hex");
        const files = new Map([["/in.pam", input]]);
        const filesystem = createMemoryFuseFileSystem();
        try {
            if (retained) await writeFuseFile(filesystem, "/in.pam", input);
            const result = retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : runMagickCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            const output = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
            const metadata = retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
            expect(Buffer.from(metadata).toString()).toBe(size);
        } finally {
            await filesystem.destroy();
        }
    });
}
