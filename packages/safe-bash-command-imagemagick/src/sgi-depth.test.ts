import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { drainCooperativeSteps, registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import { encodeImageSteps } from "./raw-output.js";
import fixtures from "./sgi-depth-cases.json" with { type: "json" };
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import type { CommandContext } from "safe-bash-contracts/command";

for (const mode of ["buffered", "sync", "retained"] as const) {
    for (const depth of [undefined, 8, 16]) {
        for (const fixture of fixtures.cases) {
            it(`matches native SGI ${fixture.name}, depth=${depth ?? "default"}, ${mode}`, async () => {
                const input = Buffer.from(fixture.pam, "hex");
                const files = new Map<string, Uint8Array>([["/in.pam", input]]);
                const fs = createMemoryFuseFileSystem();
                onTestFinished(() => fs.destroy());
                await writeFuseFile(fs, "/in.pam", input);
                const args = ["/in.pam", ...(depth ? ["-depth", String(depth)] : []), "-compress", "None", "sgi:/out.raw"];
                const result = mode === "sync" ? runMagickCliSync(args, files)
                    : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
                const bytes = mode === "retained" ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
                const expected = fixture.expected[depth === 8 ? "8" : "16"];
                // Compare the native header and bottom-up, big-endian planes directly;
                // no product SGI decoder participates in the assertion.
                expect(Buffer.from(bytes.subarray(0, 20)).toString("hex")).toBe(expected.header);
                expect(bytes.subarray(20, 512)).toEqual(new Uint8Array(492));
                expect(Buffer.from(bytes.subarray(512)).toString("hex")).toBe(expected.planes);
            });
        }
    }
}

it("allows cancellation between buffered SGI pixel chunks", async () => {
    const controller = new AbortController(), reason = new Error("cancel SGI encoding");
    let checkpoints = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++checkpoints === 4) controller.abort(reason); });
    const image = { width: 4097, height: 2, data: new Uint8Array(4097 * 2 * 4), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true } as const;
    await expect(drainCooperativeSteps(encodeImageSteps(image, { format: "sgi", netpbmDepth: 16 }), controller.signal)).rejects.toBe(reason);
    expect(checkpoints).toBe(4);
});

for (const mode of ["buffered", "sync", "retained"] as const) {
    it(`preserves the destination on pixel-cache refusal, ${mode}`, async () => {
        const input = Buffer.from(fixtures.cases[0]!.pam, "hex"), original = new TextEncoder().encode("original");
        const files = new Map<string, Uint8Array>([["/in.pam", input], ["/out.sgi", original]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.pam", input);
        await writeFuseFile(fs, "/out.sgi", original);
        const args = ["-limit", "memory", "0", "-limit", "disk", "0", "/in.pam", "-depth", "16", "sgi:/out.sgi"];
        const result = mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(mode === "retained" ? await readFuseFile(fs, "/out.sgi") : files.get("/out.sgi")).toEqual(original);
    });
}

it("accounts for both bytes of each SGI sample before replacing the destination", async () => {
    const fixture = fixtures.cases[0]!, input = Buffer.from(fixture.pam, "hex");
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const original = new TextEncoder().encode("original");
    await writeFuseFile(fs, "/in.pam", input);
    await writeFuseFile(fs, "/out.sgi", original);
    let written = 0;
    const context: CommandContext = {
        command: "magick", args: ["/in.pam", "-depth", "16", "-compress", "None", "sgi:/out.sgi"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
        registerCleanup() { return () => {}; },
        stdout: { async write() { throw new Error("unexpected stdout"); } }, stderr: { async write() {} }
    };
    bindFileOutputBudget(context, sink => ({ async write(bytes) {
        written += bytes.length;
        // This permits every byte of an 8-bit image, but refuses the 16-bit output.
        if (written > 512 + 3 * 2 * 3) throw new Error("output byte limit");
        await sink.write(bytes);
    } }));
    expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 1 });
    expect(written).toBeGreaterThan(512 + 3 * 2 * 3);
    expect(await readFuseFile(fs, "/out.sgi")).toEqual(original);
});

it("writes adjoined high-depth frames through retained -write", async () => {
    const fixture = fixtures.cases[0]!, fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.pam", Buffer.from(fixture.pam, "hex"));
    const result = await runMagickCli(["/in.pam", "/in.pam", "-write", "sgi:/out.sgi", "null:"], { filesystem: fs, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const bytes = await readFuseFile(fs, "/out.sgi");
    const planes = Buffer.from(fixture.expected["16"].planes, "hex"), size = 512 + planes.length;
    expect(bytes.length).toBe(size * 2);
    for (const offset of [0, size]) {
        expect(bytes[offset + 3]).toBe(2);
        expect(Buffer.from(bytes.subarray(offset + 512, offset + size))).toEqual(planes);
    }
});

it("expands byte samples when 16-bit SGI is requested", () => {
    const result = runMagickCliSync(["xc:#123456", "-depth", "16", "sgi:-"], new Map());
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(result.stdoutBytes![3]).toBe(2);
    expect(Buffer.from(result.stdoutBytes!.subarray(512)).toString("hex")).toBe("121234345656");
});
