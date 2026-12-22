import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./analyze-brightness-fixtures.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 Q16-HDRI outputs; no native runtime needed.
describe.each(["buffered", "retained"] as const)("built-in analyze (%s)", mode => {
    it.each(fixtures)("reports brightness for $name", async ({ files: inputs, args, expected }) => {
        const files = new Map(Object.entries(inputs).map(([path, hex]) => [path, new Uint8Array(Buffer.from(hex!, "hex"))]));
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        const result = mode === "buffered" ? await runConvertCli(args, files)
            : await runMagickCli(args, { filesystem, cwd: "/" });
        expect(result.exitCode, result.stderr).toBe(0);
        if (args.includes("-process")) expect(result.stderr).toBe("");
        const output = mode === "buffered" ? files.get("/out.meta") : await readFuseFile(filesystem, "/out.meta");
        expect(new TextDecoder().decode(output)).toBe(expected);
    });

    it("measures each image at the operator position and keeps pixels unchanged", async () => {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const input = mode === "buffered" ? new Map<string, Uint8Array>() : { filesystem, cwd: "/" };
        const result = await runMagickCli(["xc:red", "xc:white", "-process", "analyze", "-negate",
            "-format", "%[filter:brightness.mean]:%[pixel:p{0,0}];", "info:"], input);
        expect(result).toEqual({ exitCode: 0, stdout: "32767.5:srgb(0,255,255);65535:srgb(0,0,0);", stderr: "" });
    });

    it("rejects external process modules", async () => {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const result = await runMagickCli(["xc:red", "-process", "/custom/module", "info:"],
            mode === "buffered" ? new Map() : { filesystem, cwd: "/" });
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr).toContain("unsupported built-in process");
    });
});

it("supports synchronous analysis", () => {
    expect(runMagickCliSync(["xc:red", "-process", "analyze", "-format", "%[filter:brightness.mean]", "info:"], new Map()))
        .toEqual({ exitCode: 0, stdout: "32767.5", stderr: "" });
});

it("keeps analysis cooperative across pixel windows", async () => {
    const files = new Map<string, Uint8Array>();
    expect(await runConvertCli(["-size", "33x33", "xc:red", "-process", "analyze",
        "-format", "%[filter:brightness.mean]", "info:"], files))
        .toEqual({ exitCode: 0, stdout: "32767.5", stderr: "" });
});

it("retains elapsed-time limits before publishing analysis", async () => {
    const original = new TextEncoder().encode("keep"), files = new Map([["/out.meta", original]]);
    const result = await runConvertCli(["-limit", "time", "0", "xc:red", "-process", "analyze",
        "-format", "%[filter:brightness.mean]", "info:/out.meta"], files);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("resource limit");
    expect(files.get("/out.meta")).toEqual(original);
});
