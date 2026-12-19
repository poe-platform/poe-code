import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";

import { runConvertCli, runConvertCliSync } from "./index.js";
import fixtures from "./edge-depth-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-38 Q16-HDRI: equivalent 8/16-bit MIFF inputs,
// raw big-endian output, including every color and alpha sample.
for (const fixture of fixtures) for (const inputDepth of [8, 16] as const) for (const depth of [8, 16] as const) {
    it.each(["sync", "stored"])(`%s: preserves ${fixture.space} ${fixture.alpha} edge samples, ${inputDepth}-bit input to ${depth}-bit output`, async mode => {
        const input = Buffer.from(fixture[inputDepth === 8 ? "input8" : "input16"], "base64");
        const args = ["/in.miff", "-edge", "1", "-depth", String(depth), "-endian", "MSB",
            "-write", `${fixture.format}:/out`, "-format", "%wx%h", "info:/meta"];
        const files = new Map<string, Uint8Array>([["/in.miff", input]]);
        const fs = createMemoryFuseFileSystem();
        try {
            await writeFuseFile(fs, "/in.miff", input);
            const result = mode === "sync" ? runConvertCliSync(args, files)
                : await runConvertCli(args, { filesystem: fs, cwd: "/" });
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const output = mode === "sync" ? files.get("/out")! : await readFuseFile(fs, "/out");
            const metadata = mode === "sync" ? files.get("/meta")! : await readFuseFile(fs, "/meta");
            expect(new TextDecoder().decode(metadata)).toBe("3x2");
            expect(Buffer.from(output).toString("hex")).toBe(fixture[depth === 8 ? "expected8" : "expected16"]);
        } finally {
            await fs.destroy();
        }
    });
}
