import { encodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runMagickCli, runMagickCliSync } from "./index.js";

const pixels = new Uint8Array([10, 20, 30, 255, 60, 70, 80, 255, 150, 160, 170, 255, 200, 210, 220, 255]);
const png = encodePng({ width: 2, height: 2, data: pixels.slice() });

for (const mode of ["sync", "buffered", "retained"] as const) {
    async function convert(args: string[]) {
        if (mode === "sync") return runMagickCliSync(args, new Map([["/in.png", png]]));
        if (mode === "buffered") return runMagickCli(args, new Map([["/in.png", png]]));
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.png", png);
        return runMagickCli(args, { filesystem: fs, cwd: "/" });
    }

    it(`${mode}: selects local coder events without changing binary stdout`, async () => {
        for (const options of [[], ["-debug", "None"], ["-log", "%e"], ["-debug", "Coder", "+debug"], ["-debug", "Coder", "-debug", "None"]]) {
            const result = await convert([...options, "/in.png", "-depth", "8", "rgba:-"]);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            expect(result.stdoutBytes).toEqual(pixels);
        }
        const result = await convert(["-debug", "cOdEr", "-log", "%d: %e %%", "/in.png", "-depth", "8", "rgba:-"]);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdoutBytes).toEqual(pixels);
        expect(result.stderr).toBe("Coder: Read image '/in.png' %\nCoder: Write image 'rgba:-' %\n");
    });

    it(`${mode}: applies switches and formats in operation order`, async () => {
        const result = await convert(["-debug", "Coder", "-log", "%e", "/in.png", "+debug", "/in.png", "-debug", "Coder", "-log", "[%d] %e", "-depth", "8", "rgba:-"]);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr).toBe("Read image '/in.png'\n[Coder] Write image 'rgba:-'\n");
        expect(result.stdoutBytes).toEqual(new Uint8Array([...pixels, ...pixels]));
    });

    it(`${mode}: logs explicit writes and resets the format without enabling logging`, async () => {
        const result = await convert(["-debug", "Coder", "-log", "%e", "/in.png", "-depth", "8", "-write", "rgba:/copy", "+log", "rgba:-"]);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr).toBe("Read image '/in.png'\nWrite image 'rgba:/copy'\nCoder: Write image 'rgba:-'\n");
        expect(result.stdoutBytes).toEqual(pixels);
        const readFailure = await convert(["-debug", "Coder", "/absent.png", "rgba:-"]);
        expect(readFailure.exitCode).not.toBe(0);
        expect(readFailure.stderr).not.toContain("Read image");
        expect(readFailure.stderr).not.toContain("Write image");
        const writeFailure = await convert(["-debug", "Coder", "/in.png", "-delete", "0", "rgba:-"]);
        expect(writeFailure.exitCode).not.toBe(0);
        expect(writeFailure.stderr).not.toContain("Write image");
    });

    it(`${mode}: rejects unsupported domains and malformed format operands`, async () => {
        for (const options of [["-debug", "Cache"], ["-debug", "Coder,Cache"], ["-debug", ""], ["-log", "%"], ["-log", "%Q"], ["-log", "x".repeat(1025)]]) {
            const result = await convert([...options, "/in.png", "rgba:-"]);
            expect(result.exitCode).not.toBe(0);
            expect(result.stderr).toContain(options[0] === "-debug" ? "debug event" : "log format");
            expect(result.stdoutBytes).toBeUndefined();
        }
        for (const flag of ["-debug", "-log"]) {
            const result = await convert(["/in.png", flag, "rgba:-"]);
            expect(result.exitCode).toBe(11);
            expect(result.stderr).toContain(`missing argument '${flag}'`);
        }
    });

    it(`${mode}: caps diagnostic bytes while completing conversion`, async () => {
        const result = await convert(["-debug", "Coder", "-log", "é".repeat(1024), ...Array<string>(40).fill("/in.png"), "-depth", "8", "rgba:-"]);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(new TextEncoder().encode(result.stderr).length).toBeLessThanOrEqual(65536);
        expect(result.stderr).toContain("debug output truncated");
        expect(result.stdoutBytes?.length).toBe(pixels.length * 40);
    });
}

it("streams diagnostics separately from binary output in the retained API", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.png", png);
    const output: number[] = [];
    let diagnostics = "";
    const result = await runMagickCli(["-debug", "Coder", "-log", "%e", "/in.png", "-depth", "8", "rgba:-"], {
        filesystem: fs, cwd: "/",
        stdout: { async write(bytes) { output.push(...bytes); } },
        stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } }
    });
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(new Uint8Array(output)).toEqual(pixels);
    expect(diagnostics).toBe("Read image '/in.png'\nWrite image 'rgba:-'\n");
});

it("preserves input budget rejection and cancellation with debugging enabled", async () => {
    for (const cancel of [false, true]) {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.png", png);
        const controller = new AbortController();
        const reason = new Error(cancel ? "cancel image input" : "input budget exceeded");
        let charged = 0;
        const output: number[] = [];
        await expect(runMagickCli(["-debug", "Coder", "/in.png", "rgba:-"], {
            filesystem: fs, cwd: "/",
            inputBudget: { check(bytes) {
                charged = bytes;
                if (cancel) controller.abort(reason);
                else throw reason;
            } },
            stdout: { async write(bytes) { output.push(...bytes); } }
        }, undefined, controller.signal)).rejects.toBe(reason);
        expect(charged).toBeGreaterThan(0);
        expect(output).toEqual([]);
    }
});
