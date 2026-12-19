import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { describe, expect, it, onTestFinished } from "vitest";

import { runMagickCli } from "./index.js";
import fixtures from "./fixtures/function-sinusoid-hdri.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 Q16-HDRI outputs, including unselected channels.
describe.each(["map", "retained"] as const)("Sinusoid HDRI samples (%s)", mode => {
    for (const fixture of fixtures) {
        it.each(fixture.cases)("$name", async ({ args, expected }) => {
            const input = Buffer.from(fixture.input, "hex");
            const files = new Map([["/in.pam", input]]);
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            if (mode === "retained") await writeFuseFile(fs, "/in.pam", input);

            const result = await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);

            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const output = mode === "retained" ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        });
    }
});
