import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runMagickCli } from "./index.js";
import reference from "./splice-bottom.reference.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-37 Q16-HDRI RGBA16 and virtual-page output.
for (const mode of ["buffered", "retained"]) {
    it.each(reference.cases)(`clips splice rows at the bottom (${mode}): $name`, async ({ size, args, sha256, meta }) => {
        const input = Buffer.from(reference.inputs[size as keyof typeof reference.inputs], "hex");
        const files = new Map<string, Uint8Array>([["/input.pam", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.pam", input);
        const result = await runMagickCli(args, mode === "buffered" ? files : { filesystem, cwd: "/" });
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        const raw = mode === "buffered" ? files.get("/out.raw")! : await readFuseFile(filesystem, "/out.raw");
        const metadata = mode === "buffered" ? files.get("/out.meta")! : await readFuseFile(filesystem, "/out.meta");
        expect(createHash("sha256").update(raw).digest("hex")).toBe(sha256);
        expect(new TextDecoder().decode(metadata)).toBe(meta);
    });
}
