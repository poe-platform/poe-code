import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runMagickCli, runMagickCliSync } from "./index.js";

it.each(["memory", "map", "disk", "area", "width", "height", "list-length", "file", "time"])("accepts a caller %s limit", resource => {
    const result = runMagickCliSync(["-limit", resource, "1MiB", "xc:#20406080", "-depth", "8", "rgba:-"], new Map());
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe("20406080");
});

for (const retained of [false, true]) {
    it.each([
        ["-limit", "width", "1", "-size", "2x1", "xc:red"],
        ["-limit", "height", "1", "-size", "1x2", "xc:red"],
        ["-limit", "list-length", "1", "xc:red", "xc:blue"],
        ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0", "xc:red"],
        ["-limit", "area", "0", "-limit", "disk", "0", "xc:red"],
        ["-limit", "time", "0", "xc:red"],
        ["-limit", "width", "1", "xc:red", "-resize", "2x1!"],
        ["-limit", "width", "1", "(", "-limit", "width", "2", "-size", "3x1", "xc:red", ")"]
    ])(`enforces limits before replacing output (retained=${retained}): %j`, async (...args) => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/out.png", original]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/out.png", original);
        const result = retained
            ? await runMagickCli([...args, "/out.png"], { filesystem: fs, cwd: "/" })
            : runMagickCliSync([...args, "/out.png"], files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("resource limit");
        expect(retained ? await readFuseFile(fs, "/out.png") : files.get("/out.png")).toEqual(original);
    });
}

it.each(["memory", "area"])("allows %s cache fallback with disk available", async resource => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const result = await runMagickCli(["-limit", resource, "0", "xc:#20406080", "-depth", "8", "rgba:-"], { filesystem: fs, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe("20406080");
});

it.each([
    ["identify", "-limit", "width", "1", "-size", "2x1", "xc:red"],
    ["compare", "-limit", "width", "1", "-size", "2x1", "xc:red", "xc:red", "null:"],
    ["montage", "-limit", "width", "1", "-size", "2x1", "xc:red", "null:"],
    ["convert", "-limit", "width", "1", "-size", "2x1", "xc:red", "null:"]
])("enforces resource limits through %s", (...args) => {
    const result = runMagickCliSync(args, new Map());
    expect(result.exitCode).toBe(args[0] === "compare" ? 2 : 1);
    expect(result.stderr).toContain("resource limit");
});

it.each(["", "-1", "NaN", "Infinity", "1wat", "1.2.3", "KiB"])("rejects invalid quantities: %s", value => {
    const result = runMagickCliSync(["-limit", "memory", value, "xc:red", "null:"], new Map());
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("invalid argument");
});

it.each([["1KiB", 32, 0], ["1KiB", 33, 1], ["1kB", 32, 1], ["unlimited", 33, 0]])("honors buffered cache units %s at %i pixels", (value, width, exitCode) => {
    const result = runMagickCliSync(["-limit", "memory", value, "-size", `${width}x1`, "xc:red", "null:"], new Map());
    expect(result.exitCode).toBe(exitCode);
    expect(result.stderr).toBe(exitCode ? "magick: memory resource limit exceeded (buffered pixel cache)\n" : "");
});

it("does not leak limits between invocations", () => {
    expect(runMagickCliSync(["-limit", "width", "0", "xc:red", "null:"], new Map()).exitCode).toBe(1);
    expect(runMagickCliSync(["xc:red", "null:"], new Map()).exitCode).toBe(0);
});

it.each(["identify", "compare", "montage"])("applies list-length to the whole %s input list", command => {
    const args = [command, "-limit", "list-length", "1", "xc:red", "xc:blue", ...(command === "identify" ? [] : ["null:"])];
    const result = runMagickCliSync(args, new Map());
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("list-length resource limit");
});
