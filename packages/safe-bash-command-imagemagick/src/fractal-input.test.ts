import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, one thread, depth 8 RGBA.
const fixtures = [
    { spec: "", seed: "123", size: "3x3", hex: "89e897ff45a9d3ffc9f1d3ff753200ff2c000fff290668ff002500ff3e0000ff000000ff" },
    { spec: "", seed: "124", size: "3x3", hex: "d37aeeff7a69afffdfcbf5ff003f28ff13194fff722378ff380012ff00151eff000000ff" },
    { spec: "fractal", seed: "123", size: "3x3", hex: "5bff7fff00dc8aff54ef79ffff8614ffc63d14ff667147ff72573dffff3d00ffdc8c14ff" },
    { spec: "fractal", seed: "124", size: "3x3", hex: "e630ffffb312d4ffbf3defff3a8393ff8ab7daffec78e2ffc4348bff50d0b5ff84f9b0ff" },
    { spec: "red-blue", seed: "123", size: "3x3", hex: "894858ff451ab3ffc93253ff75129cff2c00d7ff2900e7ff0025d4ff3e00cfff0000ffff" },
    { spec: "red-blue", seed: "124", size: "3x3", hex: "d300afff7a0090ffdf0b75ff001fe7ff1300ffff7200f7ff3800ffff0015ffff0000ffff" },
    { spec: "", seed: "123", size: "1x1", hex: "ffffffff" }
];

for (const retained of [false, true]) {
    it.each(fixtures)(`renders native FRACTAL:$spec at $size with seed $seed (retained=${retained})`, async ({ spec, seed, size, hex }) => {
        for (const coder of ["PLASMA", "FRACTAL", "fRaCtAl"]) {
            const sentinel = Uint8Array.of(42);
            const files = new Map([["/keep", sentinel]]);
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/keep", sentinel);
            const args = Object.freeze(["-seed", seed, "-size", size, `${coder}:${spec}`, "-depth", "8", "RGBA:/out.raw"]);
            for (let repeat = 0; repeat < 2; repeat++) {
                expect(retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files))
                    .toEqual({ exitCode: 0, stdout: "", stderr: "" });
                expect(Buffer.from(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!).toString("hex")).toBe(hex);
            }
            expect(retained ? await readFuseFile(filesystem, "/keep") : files.get("/keep")).toEqual(sentinel);
        }
    });

    it(`preserves output when FRACTAL resource limits are exhausted (retained=${retained})`, async () => {
        const sentinel = Uint8Array.of(42);
        const files = new Map([["/out.raw", sentinel]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/out.raw", sentinel);
        for (const input of ["FRACTAL:", "FRACTAL:fractal"]) {
            for (const limits of [["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], ["-limit", "time", "0"]]) {
                const args = [...limits, "-seed", "123", "-size", "3x3", input, "-depth", "8", "RGBA:/out.raw"];
                const result = retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files);
                expect(result.exitCode).toBe(1);
                expect(result.stderr).toContain("resource limit");
                expect(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")).toEqual(sentinel);
            }
        }
    });
}
