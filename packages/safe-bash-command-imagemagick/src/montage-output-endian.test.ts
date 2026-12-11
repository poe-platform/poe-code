import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";

import { onTestFinished, expect, it } from "vitest";
import { runMontageCli, runMontageCliSync } from "./index.js";

const input = Buffer.concat([
    Buffer.from("P6\n2 2\n65535\n"),
    Buffer.from("123456789abcdef013572468101121223132414251526162", "hex")
]);

// Exact native ImageMagick 7.1.2-35 Q16-HDRI bytes; unequal sample bytes expose swaps.

    for (const destination of ["-", "/sheet.raw"] as const) {
        it.each([
            { depth: "16", endian: "MSB", coder: "rgb", hex: "123456789abcdef013572468101121223132414251526162" },
            { depth: "16", endian: "LSB", coder: "rgb", hex: "34127856bc9af0de57136824111022213231424152516261" },
            { depth: "16", endian: "MSB", coder: "rgba", hex: "123456789abcffffdef013572468ffff101121223132ffff414251526162ffff" },
            { depth: "16", endian: "LSB", coder: "rgba", hex: "34127856bc9afffff0de57136824ffff111022213231ffff424152516261ffff" },
            { depth: "8", endian: "MSB", coder: "rgb", hex: "12569ade1324102131415161" }
        ])(`sync ${destination}: writes $depth-bit $coder in $endian byte order`, async ({ depth, endian, coder, hex }) => {
            const args = ["/in.ppm", "-tile", "1x", "-geometry", "+0+0", "-depth", depth, "-endian", endian, `${coder}:${destination}`];

            const files = new Map([["/in.ppm", input]]);
            let output: Uint8Array;
            {
                const result = runMontageCliSync(args, files);
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
                output = destination === "-" ? result.stdoutBytes!
                    : files.get(destination)!;
            }
            expect(Buffer.from(output).toString("hex")).toBe(hex);
        });
    }

it("preserves MSB byte order when adjoining raw montage pages in a file", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.ppm", input);
    const result = await runMontageCli([
        "/in.ppm", "/in.ppm", "-tile", "1x1", "-geometry", "+0+0",
        "-depth", "16", "-endian", "MSB", "rgb:/sheet.raw"
    ], { filesystem: fs, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(await readFuseFile(fs, "/sheet.raw")).toString("hex"))
        .toBe("123456789abcdef013572468101121223132414251526162".repeat(2));
});
