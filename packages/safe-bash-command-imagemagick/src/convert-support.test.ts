import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createConvertCommand, runConvertCli, runConvertCliSync, runMagickCli, runMagickCliSync } from "./index.js";
import fixture from "./fixtures/convert-support.json" with { type: "json" };

const input = Buffer.from(fixture.input, "hex");
const expected = Buffer.from(fixture.output, "hex");
const resize = ["-filter", "Lanczos", "-resize", "9x7!", "-depth", "16", "-endian", "MSB", "RGBA:/out.raw"];

for (const mode of ["map", "retained"] as const) {
    it.each([[], ["-support", "0.5"], ["-support", "2"]].map(options => ({ options })))(`preserves native legacy resize pixels (${mode}): $options`, async ({ options }) => {
        const files = new Map([["/in.pam", input]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.pam", input);
        const result = await runConvertCli(["/in.pam", ...options, ...resize], mode === "map" ? files : { filesystem, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        expect(Buffer.from(mode === "map" ? files.get("/out.raw")! : await readFuseFile(filesystem, "/out.raw"))).toEqual(expected);
    });

    it(`keeps modern magick support rejection (${mode})`, async () => {
        const files = new Map([["/in.pam", input], ["/out.raw", expected]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.pam", input);
        await writeFuseFile(filesystem, "/out.raw", expected);
        const result = await runMagickCli(["/in.pam", "-support", "0.5", ...resize], mode === "map" ? files : { filesystem, cwd: "/" });
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr).toContain("unrecognized option '-support'");
        expect(Buffer.from(mode === "map" ? files.get("/out.raw")! : await readFuseFile(filesystem, "/out.raw"))).toEqual(expected);
    });
}

it("accepts support through sync convert and magick convert aliases", async () => {
    for (const runner of [runConvertCliSync, runMagickCliSync, runMagickCli]) {
        const files = new Map([["/in.pam", input]]);
        const result = await runner([...(runner === runConvertCliSync ? [] : ["convert"]), "/in.pam", "-support", "2", ...resize], files);
        expect(result.exitCode).toBe(0);
        expect(Buffer.from(files.get("/out.raw")!)).toEqual(expected);
    }
});

it.each([
    ["-support", "0.5", "-resize", "9x7!", "/in.pam"],
    ["(", "/in.pam", "-support", "2", ")"],
    ["/in.pam", "-set", "label", "-support", "-support", "0.5"],
    ["-label", "-support", "/in.pam", "-support", "2"]
])("preserves argument boundaries with %j", (...args) => {
    const files = new Map([["/in.pam", input]]);
    expect(runConvertCliSync([...args, ...resize], files).exitCode).toBe(0);
    if (!args.includes("-resize")) expect(Buffer.from(files.get("/out.raw")!)).toEqual(expected);
});

it("keeps an escaped support filename literal", () => {
    const files = new Map([["-support", input]]);
    expect(runConvertCliSync(["--", "-support", ...resize], files).exitCode).toBe(0);
    expect(Buffer.from(files.get("/out.raw")!)).toEqual(expected);
});

for (const mode of ["map", "retained"] as const) {
    it.each([[], [""], ["oops"], ["Infinity"], ["NaN"]])(`rejects missing or nonfinite support without replacing output (${mode}): %j`, async (...value) => {
        const files = new Map([["/in.pam", input], ["/out.raw", expected]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.pam", input);
        await writeFuseFile(filesystem, "/out.raw", expected);
        const result = await runConvertCli(["/in.pam", "-support", ...value, "RGBA:/out.raw"], mode === "map" ? files : { filesystem, cwd: "/" });
        expect(result.exitCode).not.toBe(0);
        expect(Buffer.from(mode === "map" ? files.get("/out.raw")! : await readFuseFile(filesystem, "/out.raw"))).toEqual(expected);
    });
}

it("preserves the destination when retained support conversion exceeds its output budget", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.pam", input);
    await writeFuseFile(filesystem, "/out.raw", expected);
    const argumentValues = createCommandArguments(["/in.pam", "-support", "0.5", ...resize]);
    let stderr = "";
    const context: CommandContext = {
        command: "convert", args: argumentValues.args, argumentValues,
        fs: filesystem, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        registerCleanup() {}
    };
    bindFileOutputBudget(context, () => ({ async write() { throw new Error("output budget exceeded"); } }));
    expect(await createConvertCommand().execute(context)).toEqual({ exitCode: 1 });
    expect(stderr).toContain("output budget exceeded");
    expect(Buffer.from(await readFuseFile(filesystem, "/out.raw"))).toEqual(expected);
});
