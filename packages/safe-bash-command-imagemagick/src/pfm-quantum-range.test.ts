import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: RGB samples 32/255, 64/255, 96/255.
for (const mode of ["sync", "map", "retained"] as const) {
    it(`captures and resets PFM quantum settings via ${mode}`, async () => {
        const input = Buffer.concat([Buffer.from("P6\n1 1\n255\n"), Buffer.from([32, 64, 96])]);
        const argv = ["/in.ppm", "-define", "quantum:minimum=-1", "-define", "quantum:maximum=1",
            "-write", "pfm:/range", "-define", "quantum:scale=2", "-write", "pfm:/scale",
            "+define", "quantum:minimum", "+define", "quantum:maximum", "+define", "quantum:scale", "pfm:/default"];
        const files = new Map([["/in.ppm", input]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.ppm", input);
        const result = mode === "retained" ? await runMagickCli(argv, { filesystem: fs, cwd: "/" })
            : mode === "map" ? await runMagickCli(argv, files) : runMagickCliSync(argv, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        for (const [path, hex] of [["/range", "bf3fbfc0befefeffbe7cfcfd"], ["/scale", "4580780046007c004640bc00"], ["/default", "3e0080813e8080813ec0c0c1"]]) {
            const bytes = mode === "retained" ? await readFuseFile(fs, path!) : files.get(path!)!;
            expect(Buffer.from(bytes)).toEqual(Buffer.concat([Buffer.from("PF\n1 1\n1.0\n"), Buffer.from(hex!, "hex")]));
        }
    });
}

it.each([8, 16, 32, 64])("keeps PFM binary32 samples and little-endian header at depth %s", depth => {
    const result = runMagickCliSync(["xc:#204060", "-depth", String(depth), "-endian", "LSB", "-define", "quantum:scale=2", "pfm:-"], new Map());
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(result.stdoutBytes!)).toEqual(Buffer.concat([Buffer.from("PF\n1 1\n-1.0\n"), Buffer.from("008080450080004600c04046", "hex")]));
});

it("keeps PHM normalized when quantum range settings are present", () => {
    const result = runMagickCliSync(["xc:#204060", "-endian", "MSB", "-define", "quantum:scale=2", "phm:-"], new Map());
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(result.stdoutBytes!)).toEqual(Buffer.concat([Buffer.from("PH\n1 1\n1.0\n"), Buffer.from("300434043606", "hex")]));
});
