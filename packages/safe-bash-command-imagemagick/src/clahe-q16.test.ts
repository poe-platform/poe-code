import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli } from "./index.js";
import fixtures from "./fixtures/clahe-q16.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI recordings: in.pam -clahe GEOMETRY
// -depth 16 -endian MSB -write rgba:out.raw -format %wx%h info:out.meta.
for (const retained of [false, true]) for (const fixture of fixtures) {
    it.each(fixture.cases)(`matches native Q16 CLAHE at ${fixture.width}x${fixture.height} (retained=${retained}): $geometry`, async ({ geometry, sha256, samples }) => {
        const input = Buffer.from(fixture.input, "base64"), files = new Map([["/in.pam", input]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.pam", input);
        const result = await runConvertCli(["/in.pam", "-clahe", geometry, "-depth", "16", "-endian", "MSB",
            "-write", "rgba:/out.raw", "-evaluate", "Add", "0", "-write", "rgba:/neutral.raw",
            "-format", "%wx%h", "info:/out.meta"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode, result.stderr).toBe(0);
        const output = Buffer.from(retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!);
        const metadata = retained ? await readFuseFile(fs, "/out.meta") : files.get("/out.meta")!;
        expect(Buffer.from(metadata).toString()).toBe(`${fixture.width}x${fixture.height}`);
        expect(output.length).toBe(fixture.width * fixture.height * 8);
        if (samples.length) expect([output.readUInt16BE(240 * 2), output.readUInt16BE(1617 * 2)]).toEqual(samples);
        expect(createHash("sha256").update(output).digest("hex")).toBe(sha256);
        const neutral = retained ? await readFuseFile(fs, "/neutral.raw") : files.get("/neutral.raw")!;
        expect(Buffer.from(neutral)).toEqual(output);
    });
}
