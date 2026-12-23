import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished } from "vitest";
import { createCompositeCommand, runCompositeCli, runCompositeCliSync, runMagickCli } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: opaque Over gives 0a141eff;
// standalone -stereo +0+0 gives RGB 65141e for this 1x1 PAM pair.
for (const retained of [false, true]) {
    it.each([
        { name: "unchanged Over control", settings: [], hex: "0a141eff" },
        { name: "thread", settings: ["-limit", "thread", "1"], hex: "0a141eff" },
        { name: "numeric memory", settings: ["-limit", "memory", "128"], hex: "0a141eff" },
        { name: "time", settings: ["-limit", "time", "1"], hex: "0a141eff" },
        { name: "unchanged stereo control", settings: ["-stereo", "+0+0"], hex: "65141e", coder: "RGB" },
        { name: "stereo thread", settings: ["-limit", "thread", "1", "-stereo", "+0+0"], hex: "65141e", coder: "RGB" },
        // A one-byte memory cap uses retained scratch storage; Map has no spill cache.
        { name: "one-byte memory", settings: ["-limit", "memory", "1"], hex: "0a141eff", error: retained ? undefined : "memory resource limit" },
        { name: "cache exhaustion", settings: ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], error: "resource limit" },
        { name: "time exhausted", settings: ["-limit", "time", "0"], error: "time resource limit" },
        { name: "input list admission", settings: ["-limit", "list-length", "1"], error: "list-length resource limit" },
        { name: "invalid thread", settings: ["-limit", "thread", "0"], error: "invalid argument for option '-limit'" },
        { name: "unknown resource", settings: ["-limit", "unknown", "1"], error: "unsupported resource type '-limit'" }
    ])(`$name (retained=${retained})`, async ({ settings, hex, error, coder = "RGBA" }) => {
        const header = new TextEncoder().encode("P7\nWIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n");
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([
            ["/left.pam", new Uint8Array([...header, 10, 20, 30, 255])],
            ["/right.pam", new Uint8Array([...header, 101, 111, 121, 255])],
            ["/out.raw", original]
        ]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const result = await runCompositeCli([...settings, "/left.pam", "/right.pam", "-depth", "8", `${coder}:/out.raw`],
            retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode, result.stderr).toBe(error ? 1 : 0);
        expect(result.stdout).toBe("");
        if (error) expect(result.stderr).toContain(error);
        else expect(result.stderr).toBe("");
        const output = retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
        expect(output).toEqual(error ? original : new Uint8Array(Buffer.from(hex!, "hex")));
    });

    it(`admits limits before intermediate writes (retained=${retained})`, async () => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/out.raw", original]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/out.raw", original);
        const result = await runCompositeCli(["-limit", "time", "0", "xc:red", "-write", "RGBA:/out.raw", "xc:blue", "null:"],
            retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.stderr).toContain("time resource limit");
        expect(result.exitCode).toBe(1);
        expect(retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")).toEqual(original);
    });
}

it.each([["-limit"], ["-limit", "thread"]])("rejects missing resource arguments: %j", (...settings) => {
    const result = runCompositeCliSync(["xc:red", "xc:blue", "null:", ...settings], new Map());
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("missing argument '-limit'");
});

it("forwards repeated limits after inputs through sync and magick subcommand entry points", async () => {
    const args = ["xc:red", "xc:blue", "-limit", "memory", "1", "-limit", "memory", "128", "-depth", "8", "RGBA:-"];
    for (const result of [runCompositeCliSync(args, new Map()), await runMagickCli(["composite", ...args], new Map())]) {
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(result.stdoutBytes).toEqual(new Uint8Array([255, 0, 0, 255]));
    }
});

it.each(["thread", "memory", "time"])("preserves the host input ceiling with numeric %s limits", async resource => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in", new Uint8Array(4));
    const argumentValues = createCommandArguments(["-limit", resource, "1000", "/in", "/in", "/out.png"]);
    await expect(createCompositeCommand({ limits: { maxInputBytes: 3 } }).execute({
        command: "composite", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write() {} }
    })).rejects.toThrow("input byte limit");
});
