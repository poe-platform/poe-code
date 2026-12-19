import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: exact big-endian RGBA16 samples.
for (const mode of ["Map", "retained"] as const)
it.each([
    { name: "default active alpha", options: [], alpha: true, expected: "ffffffffffff0000ffffffffffff0064" },
    { name: "explicit RGB", options: ["-channel", "RGB"], alpha: true, expected: "ffffffffffff0000ffffffffffffffff" },
    { name: "explicit alpha", options: ["-channel", "A"], alpha: true, expected: "ffffffffffff0000ffffffffffff0064" },
    { name: "inactive alpha", options: ["-alpha", "off"], alpha: true, expected: "ffffffffffffffffffffffffffffffff" },
    { name: "absent alpha", options: [], alpha: false, expected: "ffffffffffffffffffffffffffffffff" },
])(`Distance preserves channel selection: $name (${mode})`, async ({ options, alpha, expected }) => {
    const header = new TextEncoder().encode(`P7\nWIDTH 2\nHEIGHT 1\nDEPTH ${alpha ? 4 : 3}\nMAXVAL 255\nTUPLTYPE ${alpha ? "RGB_ALPHA" : "RGB"}\nENDHDR\n`);
    const input = new Uint8Array([...header, ...(alpha ? [255, 255, 255, 0, 255, 255, 255, 255] : [255, 255, 255, 255, 255, 255])]);
    const args = ["/in.pam", ...options, "-morphology", "Distance", "Manhattan:1,100", "-depth", "16", "-endian", "MSB", "rgba:/out.raw"];
    let output: Uint8Array;
    if (mode === "Map") {
        const files = new Map([["/in.pam", input]]);
        expect(runConvertCliSync(args, files)).toMatchObject({ exitCode: 0 });
        output = files.get("/out.raw")!;
    } else {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.pam", input);
        expect(await runConvertCli(args, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 0 });
        output = await readFuseFile(filesystem, "/out.raw");
    }
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
