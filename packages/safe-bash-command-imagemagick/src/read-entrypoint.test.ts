import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runConvertCliSync, runMagickCli, runMagickCliSync } from "./index.js";
import reference from "./read-entrypoint-reference.json" with { type: "json" };

for (const route of ["map", "retained"] as const) {
    for (const entrypoint of ["legacy", "modern"] as const) {
        it.each(reference.cases)(`${entrypoint} ${route}: $name`, async test => {
            const files = new Map(Object.entries(reference.inputs).map(([path, hex]) => [path, new Uint8Array(Buffer.from(hex, "hex"))]));
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            if (route === "retained") for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
            const input = route === "map" ? files : { filesystem, cwd: "/" };
            const result = await (entrypoint === "legacy" ? runConvertCli : runMagickCli)(test.args, input);
            const expected = test[entrypoint];
            expect(result.exitCode, result.stderr).toBe(expected.exitCode);
            expect(result.stdout).toBe("");
            expect(result.stdoutBytes?.length ?? 0).toBe(0);
            if (expected.error) expect(result.stderr).toContain(expected.error);
            else expect(result.stderr).toBe("");
            for (const path of ["/out.raw", "/out.meta"] as const) {
                const hex = expected.outputs[path];
                if (hex === undefined) {
                    if (route === "map") expect(files.has(path)).toBe(false);
                    else await expect(readFuseFile(filesystem, path)).rejects.toMatchObject({ code: "ENOENT" });
                } else {
                    const bytes = route === "map" ? files.get(path)! : await readFuseFile(filesystem, path);
                    expect(Buffer.from(bytes).toString("hex")).toBe(hex);
                }
            }
        });
    }
}

it.each(["sync", "magick convert map", "magick convert retained", "magick convert sync"])("rejects explicit reads through %s", async route => {
    const files = new Map<string, Uint8Array>();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const args = ["-read", "xc:red", "rgb:/out.raw"];
    const result = route === "sync" ? runConvertCliSync(args, files)
        : route === "magick convert sync" ? runMagickCliSync(["convert", ...args], files)
        : await runMagickCli(["convert", ...args], route === "magick convert map" ? files : { filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 1, stdout: "" });
    expect(result.stderr).toContain("unrecognized option '-read'");
    expect(files.has("/out.raw")).toBe(false);
    await expect(readFuseFile(filesystem, "/out.raw")).rejects.toMatchObject({ code: "ENOENT" });
});

for (const route of ["sync", "retained"] as const) {
    it.each([
        { name: "setting value", args: ["xc:red", "-set", "comment", "-read", "-format", "%[comment]", "info:"], stdout: "-read" },
        { name: "escaped operand", args: ["--", "-read", "-format", "%w,%h;", "info:"], stdout: "3,3;" },
        { name: "benchmark", args: ["-bench", "1", "-read", "xc:red", "rgb:/out.raw"], stdout: "", error: true },
    ])(`${route} preserves token roles: $name`, async ({ args, stdout, error }) => {
        const bytes = new Uint8Array(Buffer.from(reference.inputs["/a8.pam"], "hex"));
        const files = new Map([["-read", bytes]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/-read", bytes);
        const result = route === "sync" ? runConvertCliSync(args, files)
            : await runConvertCli(args, { filesystem, cwd: "/" });
        expect(result.exitCode, result.stderr).toBe(error ? 1 : 0);
        expect(result.stdout).toBe(stdout);
        if (error) expect(result.stderr).toContain("unrecognized option '-read'");
        else expect(result.stderr).toBe("");
        expect(files.has("/out.raw")).toBe(false);
        await expect(readFuseFile(filesystem, "/out.raw")).rejects.toMatchObject({ code: "ENOENT" });
    });
}
