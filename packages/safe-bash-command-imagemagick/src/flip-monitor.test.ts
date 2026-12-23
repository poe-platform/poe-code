import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";
import fixture from "./fixtures/flip-monitor.json" with { type: "json" };

for (const retained of [false, true]) {
    it.each([
        { before: [], after: [], phases: [] },
        { before: ["-monitor"], after: [], phases: fixture.phases },
        { before: ["-monitor", "+monitor"], after: [], phases: [] },
        { before: ["+monitor", "-monitor", "-quiet", "-regard-warnings"], after: [], phases: fixture.phases },
        { before: ["-monitor"], after: ["+monitor"], phases: fixture.phases.slice(0, 2) },
    ])(`reports flip phases with unchanged recorded pixels (retained=${retained}): $before $after`, async ({ before, after, phases }) => {
        const bytes = Buffer.from(fixture.input, "hex");
        const files = new Map([["/in.pam", bytes]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.pam", bytes);
        const args = [...before, "/in.pam", "-flip", ...after, "RGBA:/out.raw"];
        const result = retained
            ? await runMagickCli(args, { filesystem, cwd: "/" })
            : await runConvertCli(args, files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: phases.join("") });
        const output = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        expect(Buffer.from(output).toString("hex")).toBe(fixture.output);
    });
}

it("streams completion once per phase and reads the input only once", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.pam", Buffer.from(fixture.input, "hex"));
    let stderr = "";
    const result = await runMagickCli(["-monitor", "/in.pam", "-flip", "RGBA:/out.raw"], {
        filesystem, cwd: "/",
        inputBudget: { check(total) { expect(total).toBeLessThanOrEqual(fixture.input.length / 2); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(stderr).toBe(fixture.phases.join(""));
    expect(Buffer.from(await readFuseFile(filesystem, "/out.raw")).toString("hex")).toBe(fixture.output);
});

it.each(["Load/Image", "Flip/Image"])("honors cancellation during %s diagnostics", async phase => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.pam", Buffer.from(fixture.input, "hex"));
    const controller = new AbortController(), reason = new Error("stop conversion");
    await expect(runMagickCli(["-monitor", "/in.pam", "-flip", "RGBA:/out.raw"], {
        filesystem, cwd: "/", stderr: { async write(bytes) {
            if (new TextDecoder().decode(bytes).startsWith(phase)) controller.abort(reason);
        } }
    }, undefined, controller.signal)).rejects.toBe(reason);
    await expect(readFuseFile(filesystem, "/out.raw")).rejects.toThrow();
});

it("honors the diagnostic sink limit before writing output", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.pam", Buffer.from(fixture.input, "hex"));
    const reason = new Error("stderr byte limit");
    await expect(runMagickCli(["-monitor", "/in.pam", "-flip", "RGBA:/out.raw"], {
        filesystem, cwd: "/", stderr: { async write() { throw reason; } }
    })).rejects.toBe(reason);
    await expect(readFuseFile(filesystem, "/out.raw")).rejects.toThrow();
});

it("does not report save completion when the output sink rejects bytes", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.pam", Buffer.from(fixture.input, "hex"));
    let stderr = "";
    const result = await runMagickCli(["-monitor", "/in.pam", "-flip", "RGBA:-"], {
        filesystem, cwd: "/",
        stdout: { async write() { throw new Error("output byte limit"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result).toEqual({ exitCode: 1, stdout: "", stderr: "" });
    expect(stderr).toBe(fixture.phases.slice(0, 2).join("") + "magick: output byte limit\n");
});

for (const retained of [false, true]) {
    it(`monitors flip and each scene output when enabled after loading (retained=${retained})`, async () => {
        const bytes = Buffer.from(fixture.input, "hex"), files = new Map([["/in.pam", bytes]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.pam", bytes);
        const args = ["/in.pam", "-monitor", "-flip", "RGBA:/out-%d.raw"];
        const result = await runMagickCli(args, retained ? { filesystem, cwd: "/" } : files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: fixture.phases[1] + "Save/Image[/out-0.raw]: 100% complete\n" });
        const output = retained ? await readFuseFile(filesystem, "/out-0.raw") : files.get("/out-0.raw")!;
        expect(Buffer.from(output).toString("hex")).toBe(fixture.output);
    });
}
