import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";
import fixture from "./shave-percentage-axis.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-37 Q16 results, including hidden RGB and non-byte-aligned alpha.
for (const mode of ["map", "retained"] as const) {
    it.each(fixture.cases)(`shaves an omitted percentage axis: $name (${mode})`, async row => {
        const input = Buffer.from(fixture.inputs[row.input as keyof typeof fixture.inputs], "hex");
        const files = new Map<string, Uint8Array>([["/input.pam", input]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input.pam", input);
        const result = mode === "map" ? runMagickCliSync(row.args, files)
            : await runMagickCli(row.args, { filesystem: fs, cwd: "/" });
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const pixels = mode === "map" ? files.get("/out.raw")! : await readFuseFile(fs, "/out.raw");
        const metadata = mode === "map" ? files.get("/out.meta")! : await readFuseFile(fs, "/out.meta");
        expect(new TextDecoder().decode(metadata)).toBe(row.metadata);
        expect(createHash("sha256").update(pixels).digest("hex")).toBe(row.sha256);
    });

    for (const [width, height] of [[15, 12], [12, 15]] as const) {
        it.each(["20%", "20%x20%", "0x20%", "20x0%", "0%x", "x0%"])(
            `preserves explicit percentage axes for %s on ${width}x${height} (${mode})`, async geometry => {
                const input = Buffer.from(fixture.inputs[`${width}x${height}` as keyof typeof fixture.inputs], "hex");
                const files = new Map<string, Uint8Array>([["/input.pam", input]]);
                const fs = createMemoryFuseFileSystem();
                onTestFinished(() => fs.destroy());
                await writeFuseFile(fs, "/input.pam", input);
                const args = ["/input.pam", "-shave", geometry, "-depth", "16", "-endian", "MSB", "RGBA:/out.raw"];
                const result = mode === "map" ? runMagickCliSync(args, files)
                    : await runMagickCli(args, { filesystem: fs, cwd: "/" });
                expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
                const horizontal = ["0x20%", "0%x", "x0%"].includes(geometry) ? 0 : Math.round(width * 0.2);
                const vertical = ["20x0%", "0%x", "x0%"].includes(geometry) ? 0 : Math.round(height * 0.2);
                const source = input.subarray(input.indexOf("ENDHDR\n") + 7);
                const rows = [];
                for (let y = vertical; y < height - vertical; y++) {
                    rows.push(source.subarray((y * width + horizontal) * 8, ((y + 1) * width - horizontal) * 8));
                }
                const pixels = mode === "map" ? files.get("/out.raw")! : await readFuseFile(fs, "/out.raw");
                expect(Buffer.from(pixels)).toEqual(Buffer.concat(rows));
            }
        );
    }
}
