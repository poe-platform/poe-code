import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCli, runConvertCliSync } from "./index.js";
import hashes from "./fixtures/coalesce-palette-hashes.json" with { type: "json" };

// Pillow 9990410f002fe8e8667511e53f7454d71cb8fbda, Tests/images/dispose_none.gif.
// Hashes are native ImageMagick RGBA8 pixels, including each offset patch.
const input = new Uint8Array(readFileSync(new URL("./fixtures/dispose-none.gif", import.meta.url)));
const cases = {
    coalesced: ["-coalesce"],
    default: ["-coalesce", "-resize", "50x50"],
    lanczos: ["-coalesce", "-filter", "Lanczos", "-resize", "50x50"],
    mitchell: ["-coalesce", "-filter", "Mitchell", "-resize", "50x50"],
    "indexed-default": ["-resize", "50x50"],
    "indexed-mitchell": ["-filter", "Mitchell", "-resize", "50x50"]
};

for (const mode of ["retained", "buffered", "sync"] as const) {
    it(`${mode}: coalesce promotes palette storage and preserves animation metadata`, async () => {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.gif", input);
        const files = new Map([["/input.gif", input]]);
        const argv = ["/input.gif", "-coalesce", "-format", "%s %r %T %D %g\n", "info:"];
        const result = mode === "sync" ? runConvertCliSync(argv, files)
            : await runConvertCli(argv, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: Array.from({ length: 5 }, (_, i) => `${i} DirectClass sRGB  100 None 100x100+0+0\n`).join("") });
    });
    for (const [name, operators] of Object.entries(cases)) {
        it(`${mode}: ${name} PNG pixels match native`, async () => {
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/input.gif", input);
            const files = new Map([["/input.gif", input]]);
            const argv = ["/input.gif", ...operators, "-depth", "8", "PNG32:/frame-%d.png"];
            const result = mode === "sync" ? runConvertCliSync(argv, files)
                : await runConvertCli(argv, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const actual = [];
            for (let i = 0; i < 5; i++) {
                const bytes = mode === "retained" ? await readFuseFile(filesystem, `/frame-${i}.png`) : files.get(`/frame-${i}.png`)!;
                actual.push(createHash("sha256").update(decodeImage(bytes).data).digest("hex"));
            }
            expect(actual).toEqual(hashes[name as keyof typeof hashes]);
        });
    }
}
