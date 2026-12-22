import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";
import fixtures from "./resize-vertical-quantum-fixtures.json" with { type: "json" };

// Recorded ImageMagick 7.1.2 Q16-HDRI RGBA16 big-endian output.
// Equal axis scales choose vertical first; geometry also exercises near-equal scales.
describe.each(["map", "retained"])("vertical resize quantum storage (%s)", mode => {
    it.each(fixtures)("$name", async ({ args, input, expected }) => {
        const files = new Map<string, Uint8Array>([["/in.pam", Buffer.from(input, "hex")]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.pam", files.get("/in.pam")!);
        const result = mode === "map" ? await runConvertCli(args, files)
            : await runMagickCli(args, { filesystem: fs, cwd: "/" });
        expect(result.exitCode, result.stderr).toBe(0);
        for (const [path, hex] of Object.entries(expected)) {
            const output = mode === "map" ? files.get(path)! : await readFuseFile(fs, path);
            expect(Buffer.from(output).toString("hex")).toBe(hex);
        }
    });
});
