import { createHash } from "node:crypto";
import references from "./fixtures/jbig-output.json" with { type: "json" };
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import type { CommandContext } from "safe-bash-contracts/command";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

for (const retained of [false, true]) for (const value of [0, 255]) {
    it(`encodes an 8x8 ${value === 0 ? "black" : "white"} JBIG at the unprefixed destination, retained=${retained}`, async () => {
        const input = Buffer.concat([Buffer.from("P5\n8 8\n255\n"), Buffer.alloc(64, value)]);
        const files = new Map<string, Uint8Array>([["/in.png", input]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.png", input);
        const result = await runConvertCli(["/in.png", "JBIG:/out.raw"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw");
        expect(bytes).toBeDefined();
        expect([...bytes!.subarray(0, 12)]).toEqual([0, 0, 1, 0, 0, 0, 0, 8, 0, 0, 0, 8]);
        expect(Buffer.from(bytes!).toString("hex")).toBe(references.cases.find(record => record.name === (value === 0 ? "black" : "white"))!.encoded);
        const paths = retained ? (await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)) : [...files.keys()].map(path => path.slice(1));
        expect(paths.sort()).toEqual(["in.png", "out.raw"]);
    });
}

it("keeps ordinary grayscale output unchanged", () => {
    const input = Buffer.concat([Buffer.from("P5\n8 8\n255\n"), Buffer.from(Array.from({ length: 64 }, (_, i) => i * 4))]);
    const result = runConvertCliSync(["/in.png", "-depth", "8", "gray:-"], new Map([["/in.png", input]]));
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(result.stdoutBytes).toEqual(new Uint8Array(input.subarray(11)));
});

for (const fixture of references.cases.filter(record => record.name !== "black" && record.name !== "white")) {
    it(`preserves the recorded ${fixture.name} readback on both product routes`, async () => {
        const { width, height } = fixture;
        const gray = Uint8Array.from({ length: width * height }, (_, i) => (i * 37 + Math.floor(i / width) * 13) % 101 < 50 ? 0 : 255);
        expect(createHash("sha256").update(gray).digest("hex")).toBe(fixture.graySha256);
        const input = Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`), gray]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.pgm", input);
        for (const route of [new Map([["/in.pgm", input]]), { filesystem: fs, cwd: "/" }]) {
            const result = await runConvertCli(["/in.pgm", "jbig:-"], route);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            // These complete streams were independently decoded by JBIG-KIT 2.1;
            // every pixel matched the source. No host codecs run in this suite.
            expect(createHash("sha256").update(result.stdoutBytes!).digest("hex")).toBe(fixture.encodedSha256);
        }
    });
}

it.each(["/out.jbig", "/out.jbg", "jbg:/out.raw"])("supports %s and synchronous -write without changing the following grayscale output", target => {
    const input = Buffer.concat([Buffer.from("P5\n8 8\n255\n"), Buffer.alloc(64)]);
    const files = new Map<string, Uint8Array>([["/in.png", input]]);
    const result = runConvertCliSync(["/in.png", "-write", target, "-depth", "8", "gray:-"], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(result.stdoutBytes).toEqual(new Uint8Array(64));
    expect(Buffer.from(files.get(target.includes(":") ? "/out.raw" : target)!).toString("hex")).toBe(references.cases[0]!.encoded);
});

for (const retained of [false, true]) for (const limits of [["memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], ["time", "0"]]) {
    it(`refuses ${limits[0]}=0 without publishing, retained=${retained}`, async () => {
        const input = Buffer.concat([Buffer.from("P5\n8 8\n255\n"), Buffer.alloc(64)]), original = new TextEncoder().encode("KEEP");
        const files = new Map<string, Uint8Array>([["/in.png", input], ["/out.raw", original]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const result = await runConvertCli(["-limit", ...limits, "/in.png", "JBIG:/out.raw"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")).toEqual(new Uint8Array(original));
    });
}

for (const refusal of ["cpu", "memory", "output", "cancel", "none"] as const) {
    it(`honors ${refusal} during retained encoding and releases reservations`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const input = Buffer.concat([Buffer.from("P5\n8 8\n255\n"), Buffer.alloc(64)]), original = new TextEncoder().encode("KEEP");
        await writeFuseFile(fs, "/in.png", input);
        await writeFuseFile(fs, "/out.raw", original);
        const controller = new AbortController(), sentinel = new Error(`${refusal} refused JBIG`);
        let live = 0, publishing = false, checks = 0, outputBytes = 0;
        const publish = fs.publish!.bind(fs);
        vi.spyOn(fs, "publish").mockImplementation((...args) => { publishing = true; return publish(...args); });
        const context: CommandContext = {
            command: "magick", args: ["/in.png", "JBIG:/out.raw"], fs, cwd: "/", env: {}, signal: controller.signal,
            stdin: (async function* () {})(), stdout: { write: vi.fn(async () => {}) }, stderr: { write: vi.fn(async () => {}) },
            registerCleanup() { return () => {}; },
            checkBudget() {
                if (publishing && ++checks === 3) {
                    if (refusal === "cpu") throw sentinel;
                    if (refusal === "cancel") controller.abort(sentinel);
                }
            },
            memoryBudget: { reserve(bytes) {
                if (publishing && refusal === "memory") throw sentinel;
                live += bytes;
                return () => { live -= bytes; };
            } },
        };
        bindFileOutputBudget(context, sink => ({ async write(bytes) {
            outputBytes += bytes.length;
            if (refusal === "output" && outputBytes > 20) throw sentinel;
            await sink.write(bytes);
        } }));
        if (refusal === "none") {
            expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 0 });
            expect(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex")).toBe(references.cases[0]!.encoded);
            expect(checks).toBeGreaterThan(3);
        } else {
            if (refusal === "output") expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 1 });
            else await expect(createMagickCommand().execute(context)).rejects.toBe(sentinel);
            expect(await readFuseFile(fs, "/out.raw")).toEqual(original);
        }
        expect(live).toBe(0);
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.png", "out.raw"]);
    });
}
