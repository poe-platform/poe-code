import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI writes MM for either explicit -endian value.

    it.each([
        { options: [], marker: "II" },
        { options: ["-endian", "MSB"], marker: "MM" },
        { options: ["-endian", "LSB"], marker: "MM" },
        { options: ["-endian", "Undefined"], marker: "MM" },
        { options: ["-endian", "LSB", "+endian"], marker: "MM" },
        { options: ["-endian", "MSB", "-define", "tiff:endian=lsb"], marker: "II" },
        { options: ["-endian", "LSB", "-define", "tiff:endian=msb"], marker: "MM" },
        { options: ["-define", "tiff:endian=lsb", "-endian", "MSB"], marker: "II" },
        { options: ["-endian", "LSB", "-define", "tiff:endian=lsb", "+define", "tiff:endian"], marker: "MM" }
    ])(`sync: writes native TIFF byte order with $options`, async ({ options, marker }) => {
        const argv = ["xc:#123456789abc", "-depth", "16", ...options, "-write", "/copy.tif", "TIFF:-"];

        const files = new Map<string, Uint8Array>();

        const stderr = "";

        const result: { exitCode: number; stderr?: string; stdoutBytes?: Uint8Array } = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr ?? stderr).toBe("");
        const stdout = result.stdoutBytes!;
        const written = files.get("/copy.tif")!;
        for (const bytes of [stdout, written]) {
            expect(new TextDecoder().decode(bytes.subarray(0, 2))).toBe(marker);
            expect(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(2, marker === "II")).toBe(42);
            expect(decodeImage(bytes).data).toEqual(Uint8Array.of(18, 86, 154, 255));
        }
    });

    it.each(["TIFF", "TIFF64"])(`sync: applies explicit endian to separate %s frames`, async format => {
        const files = new Map<string, Uint8Array>();

        const args = ["xc:#123456789abc", "xc:#123456789abc", "-depth", "16", "-endian", "LSB", "+adjoin",
            "-write", `${format}:/copy.tif`, `${format}:/out.tif`];
        const result = runMagickCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        for (const path of ["/copy-0.tif", "/copy-1.tif", "/out-0.tif", "/out-1.tif"]) {
            const bytes = files.get(path)!;
            expect(new TextDecoder().decode(bytes.subarray(0, 2))).toBe("MM");
            expect(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(2)).toBe(format === "TIFF" ? 42 : 43);
            expect(decodeImage(bytes).data).toEqual(Uint8Array.of(18, 86, 154, 255));
        }
    });
