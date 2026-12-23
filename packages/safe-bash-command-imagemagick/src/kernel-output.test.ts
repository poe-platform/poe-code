import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runMagickCliSync } from "./index.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI outputs; -36 agrees.
const gray = Uint8Array.from(Buffer.from("50350a3220320a3235350a004080ff", "hex"));
const gray16 = Uint8Array.from(Buffer.from("50350a3320310a36353533350a00018000fffe", "hex"));
const rgb = Uint8Array.from(Buffer.from("50360a3320310a3235350aff00004080c00000ff", "hex"));
for (const retained of [false, true]) {
    it.each([
        { input: gray, options: [], target: "KERNEL:/out.meta", expected: "2x2:0,0.25098,0.501961,1\n" },
        { input: gray, options: [], target: "/out.kernel", expected: "2x2:0,0.25098,0.501961,1\n" },
        { input: rgb, options: [], target: "kernel:/out.meta", expected: "3x1:0.212656,0.466706,0.072186\n" },
        { input: rgb, options: ["-precision", "3"], target: "kernel:/out.meta", expected: "3x1:0.213,0.467,0.0722\n" },
        { input: rgb, options: ["-intensity", "Average"], target: "kernel:/out.meta", expected: "3x1:0.333333,0.501961,0.333333\n" },
        { input: rgb, options: ["-colorspace", "RGB"], target: "kernel:/out.meta", expected: "3x1:0.212656,0.466706,0.072186\n" },
        { input: rgb, options: ["-colorspace", "CMYK"], target: "kernel:/out.meta", expected: "3x1:0.212656,0.466706,0.072186\n" },
        { input: gray16, options: [], target: "KERNEL:/out.meta", expected: "3x1:1.5259e-05,0.500008,0.999985\n" },
        { input: gray16, options: ["-precision", "10"], target: "KERNEL:/out.meta", expected: "3x1:1.52590219e-05,0.5000076295,0.999984741\n" },
        { input: gray16, options: ["-evaluate", "multiply", "0.5"], target: "KERNEL:/out.meta", expected: "3x1:7.62951e-06,0.250004,0.499992\n" },
        { input: gray, options: ["-intensity", "MS"], target: "KERNEL:/out.meta", expected: "2x2:0,0.25098,0.501961,1\n" },
    ])(`writes KERNEL coefficients to $target with $options, retained=${retained}`, async ({ input, options, target, expected }) => {
        const original = input.slice();
        const files = new Map([["/in.pnm", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        if (retained) await writeFuseFile(filesystem, "/in.pnm", input);
        const backend = retained ? { filesystem, cwd: "/" } : files;
        expect(await runConvertCli(["/in.pnm", ...options, target], backend)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const path = target.includes(":") ? target.slice(target.indexOf(":") + 1) : target;
        expect(new TextDecoder().decode(retained ? await readFuseFile(filesystem, path) : files.get(path))).toBe(expected);
        expect(retained ? await readFuseFile(filesystem, "/in.pnm") : files.get("/in.pnm")).toEqual(original);
        const names = retained ? (await readFuseDirectory(filesystem, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)) : [...files.keys()];
        expect(names.sort()).toEqual(["/in.pnm", path]);
        if (input === rgb && options.length === 0) {
            expect(await runConvertCli(["/in.pnm", "-depth", "8", "RGB:-"], backend))
                .toMatchObject({ exitCode: 0, stderr: "", stdoutBytes: rgb.slice(-9) });
        }
    });

    it(`supports intermediate writes and stdout without changing image output, retained=${retained}`, async () => {
        const files = new Map([["/in.pnm", rgb]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        if (retained) await writeFuseFile(filesystem, "/in.pnm", rgb);
        const result = await runConvertCli(["/in.pnm", "-write", "KERNEL:-", "-depth", "8", "RGB:/out.raw"], retained ? { filesystem, cwd: "/" } : files);
        expect(result).toEqual({ exitCode: 0, stdout: "3x1:0.212656,0.466706,0.072186\n", stderr: "" });
        expect(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")).toEqual(rgb.slice(-9));
    });

    it.each(["/out.kernel", "KERNEL:/out-%02d.meta"])(`writes separate scene files for %s, retained=${retained}`, async target => {
        const files = new Map<string, Uint8Array>();
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const result = await runConvertCli(["xc:red", "xc:blue", "-scene", "4", "-write", target, "null:"], retained ? { filesystem, cwd: "/" } : files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        for (const [index, value] of ["0.212656", "0.072186"].entries()) {
            const path = target.startsWith("KERNEL:") ? `/out-0${index + 4}.meta` : `/out-${index + 4}.kernel`;
            expect(new TextDecoder().decode(retained ? await readFuseFile(filesystem, path) : files.get(path))).toBe(`1x1:${value}\n`);
        }
    });

    for (const limits of [["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], ["-limit", "time", "0"]]) {
        it(`preserves input and destination on ${limits[1]} rejection, retained=${retained}`, async () => {
            const keep = Uint8Array.of(42);
            const files = new Map([["/in.pnm", gray], ["/out.kernel", keep]]);
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            if (retained) for (const [path, data] of files) await writeFuseFile(filesystem, path, data);
            const result = await runConvertCli([...limits, "/in.pnm", "/out.kernel"], retained ? { filesystem, cwd: "/" } : files);
            expect(result.exitCode).toBe(1);
            expect(retained ? await readFuseFile(filesystem, "/out.kernel") : files.get("/out.kernel")).toEqual(keep);
            expect(retained ? await readFuseFile(filesystem, "/in.pnm") : files.get("/in.pnm")).toEqual(gray);
        });
    }
}

it.each([
    { args: ["xc:rgba(255,0,0,0.1)"], expected: "1x1:0.212656\n" },
    { args: ["xc:rgba(255,0,0,0.1)", "-alpha", "deactivate"], expected: "1x1:-\n" },
    { args: ["xc:red", "xc:blue"], expected: "1x1:0.212656\n1x1:0.072186\n" },
])("writes KERNEL stdout through the synchronous SDK: $args", ({ args, expected }) => {
    expect(runMagickCliSync([...args, "KERNEL:-"], new Map())).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
});

it("streams KERNEL coefficients across retained chunks through the public command", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const argumentValues = createCommandArguments(["-size", "513x1", "xc:red", "KERNEL:-"]);
    let stdout = "", stderr = "";
    const result = await createMagickCommand().execute({
        command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(result.exitCode).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toBe(`513x1:${Array(513).fill("0.212656").join(",")}\n`);
});
