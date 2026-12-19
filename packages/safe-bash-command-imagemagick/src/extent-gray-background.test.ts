import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { describe, expect, it, onTestFinished } from "vitest";

import { runConvertCli } from "./index.js";
import recorded from "./extent-gray-background-cases.json" with { type: "json" };

// Metadata recorded with ImageMagick 7.1.2-38 Q16. Pixels retain the existing
// correct output for opaque, binary, and partial GrayAlpha MIFF inputs.
describe.each(["buffered", "retained"] as const)("GrayAlpha extent (%s)", mode => {
    it.each(recorded.cases)("promotes input $input onto $background at $geometry/$depth-bit", async ({ input, background, depth, geometry, pixels }) => {
        const bytes = Buffer.from(recorded.inputs[input]!, "base64");
        const files = new Map<string, Uint8Array>([["/in.miff", bytes]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.miff", bytes);
        const result = await runConvertCli(["/in.miff", "-gravity", "center", "-background", background,
            "-extent", geometry, "-depth", depth, "-endian", "MSB", "-format", "%wx%h %[colorspace] %[channels]",
            "-write", "info:/meta", "rgba:/out"], mode === "retained" ? { filesystem, cwd: "/" } : files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const meta = mode === "retained" ? await readFuseFile(filesystem, "/meta") : files.get("/meta")!;
        const output = mode === "retained" ? await readFuseFile(filesystem, "/out") : files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(pixels);
        expect(new TextDecoder().decode(meta)).toBe(`${geometry} sRGB srgba 4.0`);
    });

    it.each(["white", "#80808080", "none"])("preserves Gray metadata on %s", async background => {
        const bytes = Buffer.from(recorded.inputs[2]!, "base64");
        const files = new Map<string, Uint8Array>([["/in.miff", bytes]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.miff", bytes);
        const result = await runConvertCli(["/in.miff", "-background", background, "-extent", "5x4",
            "-format", "%[colorspace] %[channels]", "info:/meta"], mode === "retained" ? { filesystem, cwd: "/" } : files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const meta = mode === "retained" ? await readFuseFile(filesystem, "/meta") : files.get("/meta")!;
        expect(new TextDecoder().decode(meta)).toBe("Gray graya 2.0");
    });

    it("converts the promoted colored background to Gray in subsequent operations", async () => {
        const bytes = Buffer.from(recorded.inputs[2]!, "base64");
        const files = new Map<string, Uint8Array>([["/in.miff", bytes]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.miff", bytes);
        const result = await runConvertCli(["/in.miff", "-gravity", "center", "-background", "#c0804080",
            "-extent", "5x4", "-colorspace", "Gray", "-depth", "8", "rgba:/out"],
            mode === "retained" ? { filesystem, cwd: "/" } : files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = mode === "retained" ? await readFuseFile(filesystem, "/out") : files.get("/out")!;
        expect([...output.subarray(0, 4)]).toEqual([137, 137, 137, 128]);
    });
});
