import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";
import cases from "./ubrl-alpha-cases.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 Q16-HDRI output, including odd-width and final-row padding.
for (const retained of [false, true]) {
    it.each(cases)(`matches native bilevel output: $name, retained=${retained}`, async ({ args, hex }) => {
        const files = new Map<string, Uint8Array>();
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const result = retained
            ? await runMagickCli(args, { filesystem, cwd: "/" })
            : runMagickCliSync(args, files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("out.raw")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
}
