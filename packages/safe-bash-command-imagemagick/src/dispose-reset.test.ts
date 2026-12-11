import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCliSync, runMogrifyCli } from "./index.js";

    it.each([
        { inputs: ["-dispose", "Previous", "+dispose", "xc:red"], expected: "Undefined;" },
        { inputs: ["+dispose", "xc:red"], expected: "Undefined;" },
        { inputs: ["-dispose", "Previous", "xc:red"], expected: "Previous;" },
        { inputs: ["xc:red"], expected: "Undefined;" },
        { inputs: ["-dispose", "Previous", "xc:red", "+dispose", "xc:blue"], expected: "Previous;Undefined;" },
        { inputs: ["+dispose", "-dispose", "Background", "xc:red"], expected: "Background;" }
    ])(`sync: frame disposal for $inputs`, async ({ inputs, expected }) => {
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const args = [...inputs, "-format", "%D;", "info:out"];

        const result = runMagickCliSync(args, files);
        expect({ ...result }).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        expect(new TextDecoder().decode(files.get("out"))).toBe(expected);
    });

for (const retained of [false, true]) {
    it(`mogrify accepts +dispose without consuming the filename (retained=${retained})`, async () => {
        const files = new Map<string, Uint8Array>(), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        expect(runMagickCliSync(["xc:red", "in.miff"], files).exitCode).toBe(0);
        await writeFuseFile(fs, "/in.miff", files.get("in.miff")!);
        const result = await runMogrifyCli(["-dispose", "Previous", "+dispose", "in.miff"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        const output = retained ? await readFuseFile(fs, "/in.miff") : files.get("in.miff")!;
        expect(runMagickCliSync(["in.miff", "-format", "%D;", "info:"], new Map([["in.miff", output]])))
            .toMatchObject({ exitCode: 0, stdout: "Undefined;", stderr: "" });
    });
}
