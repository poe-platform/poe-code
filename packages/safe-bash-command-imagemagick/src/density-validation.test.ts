import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { readImageMetadata } from "@poe-code/image-ast";

import { runCompareCliSync, runMagickCliSync, runMogrifyCli } from "./index.js";

    for (const beforeInput of [false, true]) {
        for (const output of ["/saved.png", "PNG24:-", "info:-"]) {
            it.each(["xyz", "72junk", "100x50", "100,50", "100/50"])(
                `sync: density %s beforeInput=${beforeInput} output=${output}`,
                async density => {
                    const keep = new TextEncoder().encode("KEEP");
                    const files = new Map([["/saved.png", keep]]);

                    const options = ["-units", "PixelsPerCentimeter", "-density", density];
                    const args = [...(beforeInput ? [...options, "xc:red"] : ["xc:red", ...options]),
                        "-format", "%x/%y/%U", output];

                    const result = runMagickCliSync(args, files);
                    const saved = files.get("/saved.png")!;
                    const valid = density.startsWith("100");
                    expect(result.exitCode, result.stderr).toBe(valid ? 0 : 1);
                    if (!valid) {
                        expect(result.stderr).toContain("invalid argument");
                        expect(result.stderr).toContain("-density");
                        expect(result.stderr).toContain(density);
                        expect(result.stdout).toBe("");
                        expect(saved).toEqual(keep);
                    } else {
                        expect(result.stderr).toBe("");
                        if (output === "info:-") expect(result.stdout).toBe("100/50/PixelsPerCentimeter");
                        else {
                            const bytes = output === "/saved.png" ? saved : "stdoutBytes" in result && result.stdoutBytes
                                ? result.stdoutBytes : new Uint8Array(Buffer.from(result.stdout, "latin1"));
                            expect(readImageMetadata(bytes).resolution).toEqual({ x: 10000, y: 5000, unit: "meter" });
                        }
                        if (output !== "/saved.png") expect(saved).toEqual(keep);
                    }
                }
            );
        }
    }

    it(`sync: compare rejects invalid density before replacing its destination`, async () => {
        const keep = new TextEncoder().encode("KEEP"), files = new Map([["/saved.png", keep]]);

        const args = ["xc:red", "xc:red", "-density", "xyz", "/saved.png"];
        const result = runCompareCliSync(args, files);
        expect(result.exitCode).toBe(2);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("invalid argument");
        expect(result.stderr).toContain("-density");
        expect(files.get("/saved.png")).toEqual(keep);
    });

for (const retained of [false, true]) {
    it(`mogrify preserves input for invalid density (retained=${retained})`, async () => {
        const input = new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n");
        const files = new Map([["/input.ppm", input]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.ppm", input);
        const result = await runMogrifyCli(["-density", "xyz", "/input.ppm"], retained ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("-density");
        expect(retained ? await readFuseFile(filesystem, "/input.ppm") : files.get("/input.ppm")).toEqual(input);
    });
}
