import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it } from "vitest";

import { runCompareCli, runConvertCli, runMagickCli } from "./index.js";
import fixtures from "./compare-transparency-fixtures.json" with { type: "json" };

it.each(fixtures.cases)("composites source transparency: $name", async ({ command, args, inputs, outputs, exitCode, stderr }) => {
    for (const retained of [false, true]) {
        const files = new Map(Object.entries(inputs).map(([path, hex]) => [path, Buffer.from(hex!, "hex")]));
        const filesystem = createMemoryFuseFileSystem();
        try {
            if (retained) for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
            const input = retained ? { filesystem, cwd: "/" } : files;
            const run = command === "compare" ? runCompareCli : retained ? runMagickCli : runConvertCli;
            expect(await run(args, input)).toMatchObject({ exitCode, stdout: "", stderr });
            for (const [path, hex] of Object.entries(outputs)) {
                const actual = retained ? await readFuseFile(filesystem, path) : files.get(path)!;
                const expected = Buffer.from(hex!, "hex");
                if (path.endsWith(".png")) {
                    const image = decodeImage(actual), reference = decodeImage(expected);
                    expect([image.width, image.height, ...image.data]).toEqual([reference.width, reference.height, ...reference.data]);
                } else expect(Buffer.from(actual).toString("hex")).toBe(hex);
            }
            for (const [path, hex] of Object.entries(inputs)) {
                const actual = retained ? await readFuseFile(filesystem, path) : files.get(path)!;
                expect(Buffer.from(actual).toString("hex")).toBe(hex);
            }
        } finally {
            filesystem.destroy();
        }
    }
});
