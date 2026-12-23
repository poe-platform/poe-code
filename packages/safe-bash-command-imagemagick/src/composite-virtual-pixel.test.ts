import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runCompositeCli } from "./index.js";
import reference from "./composite-virtual-pixel.json" with { type: "json" };

for (const route of ["map", "retained"] as const) {
    it.each(reference.cases)(`${route}: composite forwards edge pixels at $depth-bit depth`, async ({ depth, map, base, rgba }) => {
        const files = new Map([
            ["/map.pam", Buffer.from(map, "hex")],
            ["/base.pam", Buffer.from(base, "hex")]
        ]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        if (route === "retained") for (const [path, data] of files) await writeFuseFile(filesystem, path, data);
        for (const setting of [[], ["-virtual-pixel", "edge"], ["-virtual-pixel", "edge", "+virtual-pixel"]]) {
            const result = await runCompositeCli([
                ...setting, "-displace", "1x1", "/map.pam", "/base.pam",
                "-depth", String(depth), "-endian", "MSB", "RGBA:/out.raw"
            ], route === "map" ? files : { filesystem, cwd: "/" });
            expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
            const output = route === "map" ? files.get("/out.raw")! : await readFuseFile(filesystem, "/out.raw");
            expect(Buffer.from(output).toString("hex")).toBe(rgba);
        }
    });

    it(`${route}: composite rejects an invalid virtual pixel method before reading inputs`, async () => {
        const files = new Map([["/out.raw", Buffer.from("KEEP")]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/out.raw", files.get("/out.raw")!);
        const result = await runCompositeCli([
            "-virtual-pixel", "bogus", "/missing-map.pam", "/missing-base.pam", "RGBA:/out.raw"
        ], route === "map" ? files : { filesystem, cwd: "/" });
        expect(result).toEqual({ exitCode: 1, stdout: "", stderr: "composite: unrecognized virtual pixel method 'bogus'\n" });
        const output = route === "map" ? files.get("/out.raw")! : await readFuseFile(filesystem, "/out.raw");
        expect(Buffer.from(output).toString()).toBe("KEEP");
    });
}
