import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runConvertCliSync } from "./index.js";
import cases from "./sharpen-precision-cases.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-38 Q16-HDRI samples, including alpha.
for (const retained of [false, true]) for (const inputDepth of [8, 16]) for (const outputDepth of [8, 16]) {
    it.each(cases)(`preserves sharpen precision for $name (${inputDepth} -> ${outputDepth}, retained=${retained})`, async ({ fixture, equivalentInput16, coder, expected, expected8 }) => {
        const input = new Uint8Array(Buffer.from(inputDepth === 8 ? fixture : equivalentInput16, "base64"));
        const args = ["/in.miff", "-sharpen", "1x1", "-depth", String(outputDepth), "-endian", "MSB", "-write", `${coder}:/out`, "-format", "%wx%h", "info:/meta"];
        const files = new Map([["/in.miff", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.miff", input);
        const result = retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = retained ? await readFuseFile(filesystem, "/out") : files.get("/out")!;
        const geometry = retained ? await readFuseFile(filesystem, "/meta") : files.get("/meta")!;
        expect(new TextDecoder().decode(geometry)).toBe("3x2");
        expect(Buffer.from(output).toString("hex")).toBe(outputDepth === 16 ? expected : expected8);
    });
}
