import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync } from "./index.js";

// Exact RGBA SHA-256 references from @ai-ecoverse/wasm-imagemagick 7.1.2-38-1 (Q16-HDRI).
const cases = [
    { width: 32, height: 24, filter: "Gaussian", pattern: "checker", steps: 1, hash: "8d810fd39a6d0b94a6cfbdff4e169b657159110242b58394e9ef427b31bd0f4e" },
    { width: 32, height: 24, filter: "Gaussian", pattern: "checker", steps: 2, hash: "4457593e4d0c57f1f258ba67f40c544cdaba4b9ddfe6a296bfd982c92a52aa67" },
    { width: 32, height: 24, filter: "Gaussian", pattern: "checker", steps: 3, hash: "55b1209f88d2f8b34f48ec391194111b4d0eadf0d6ee091142240807c44bec03" },
    { width: 32, height: 24, filter: "Gaussian", pattern: "uniform", steps: 3, hash: "c9285e08bbc79a71fab78a5d688ddb7bf4c9be55cf06d283659d14535a94ace5" },
    { width: 32, height: 24, filter: "Lanczos", pattern: "checker", steps: 1, hash: "b9fd3422449a2058b4b7b744b4b4e62674b5f8fdf62f8a1e0a75155d5ebba938" },
    { width: 32, height: 24, filter: "Lanczos", pattern: "checker", steps: 2, hash: "d2e0d409b620aefdca9b311b29c278d50529751da7e737a65fa80a9295de0315" },
    { width: 32, height: 24, filter: "Lanczos", pattern: "checker", steps: 3, hash: "a83279509d8ecf34251ccb16416bf57ef422e5b371438fba8c5b4b33415b2486" },
    { width: 32, height: 24, filter: "Lanczos", pattern: "uniform", steps: 3, hash: "c9285e08bbc79a71fab78a5d688ddb7bf4c9be55cf06d283659d14535a94ace5" },
    { width: 64, height: 48, filter: "Gaussian", pattern: "checker", steps: 1, hash: "f2fcee28b12ef2808d9bf6bebcf3550d98f40ad186f75ab7bd21a1510cb8b231" },
    { width: 64, height: 48, filter: "Gaussian", pattern: "checker", steps: 2, hash: "b9027859fb03a59e4bfca89a74408fcb3aef52bd630c95176c7a4c10abd041ff" },
    { width: 64, height: 48, filter: "Gaussian", pattern: "checker", steps: 3, hash: "b24453add962819c0173a2083fdd2a3a36498dc5d8d08622688a7dfd99dcda62" },
    { width: 64, height: 48, filter: "Gaussian", pattern: "uniform", steps: 3, hash: "52fc14fec9cb4c2e43c2c4810a467efe2ced1b5b67612bc2257f2886a3eb03bb" },
    { width: 64, height: 48, filter: "Lanczos", pattern: "checker", steps: 1, hash: "5350c0c321638706bc93852a5a9a0cd8b4f36558323fe420a5b1bca907e07d6e" },
    { width: 64, height: 48, filter: "Lanczos", pattern: "checker", steps: 2, hash: "3dc0a2a811c7c9ae628314ac48ad07f5b1665cf98f182ac6ae6143a70bef17ab" },
    { width: 64, height: 48, filter: "Lanczos", pattern: "checker", steps: 3, hash: "a79864fea05e2c38eef3456a6d7d540ec672e9d902ce24cc2ebef3deefb9be7e" },
    { width: 64, height: 48, filter: "Lanczos", pattern: "uniform", steps: 3, hash: "52fc14fec9cb4c2e43c2c4810a467efe2ced1b5b67612bc2257f2886a3eb03bb" },
];

describe.each(["retained", "sync"])("repeated HDRI resize (%s)", mode => {
    it.each(cases)("$width x $height $pattern $filter after $steps resizes", async ({ width, height, filter, pattern, steps, hash }) => {
        const pixels = Uint8Array.from({ length: width * height * 4 }, (_, i) => {
            const odd = (Math.floor(i / 4) % width + Math.floor(i / 4 / width)) % 2;
            return (pattern === "uniform" ? [127, 128, 129, 255] : odd ? [255, 0, 0, 255] : [0, 0, 255, 255])[i % 4]!;
        });
        const input = Buffer.concat([
            Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=${width} rows=${height} depth=8\ncolorspace=sRGB compression=None\n\f\n:\x1a`), pixels,
        ]);
        const sizes = [[width * 2, height * 2], [width * 5 / 8, height * 5 / 8], [width, height]].slice(0, steps);
        const args = ["/in.miff", "-filter", filter,
            ...sizes.flatMap(([w, h]) => ["-resize", `${w}x${h}!`, "-depth", "8"]),
            "-write", "rgba:/out", "-format", "%w,%h", "info:"];
        const files = new Map<string, Uint8Array>([["/in.miff", input]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.miff", input);
        const result = mode === "sync" ? runConvertCliSync(args, files) : await runConvertCli(args, { filesystem: fs, cwd: "/" });
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdout).toBe(sizes.at(-1)!.join(","));
        const output = mode === "sync" ? files.get("/out")! : await readFuseFile(fs, "/out");
        expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
    });
});
