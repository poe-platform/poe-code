import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import type { CommandContext } from "safe-bash-contracts/command";
import { decodeCcittFax } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

const input = Uint8Array.from(Buffer.from("50340a313620340a0000ffffaa555aa5", "hex"));
// This stream was independently decoded with native libtiff; all 64 pixels matched.
const encodedHex = "26a0b9a83723a23a23a23e474474474470dc9aa23a2e88e88e88f91d11c370010010";
const gray = Uint8Array.from({ length: 64 }, (_, i) => input[8 + Math.floor(i / 8)]! & (128 >> (i % 8)) ? 0 : 255);

for (const retained of [false, true]) {
    it(`writes explicit GROUP4 at the requested path and keeps controls unchanged, retained=${retained}`, async () => {
        const files = new Map([["/in.pbm", input]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.pbm", input);
        const result = await runConvertCli(["/in.pbm", "-write", "GROUP4:/out.raw", "-write", "/out.group4", "-depth", "8", "gray:-"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(result.stdoutBytes).toEqual(gray);
        const paths = retained ? (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)) : [...files.keys()];
        expect(paths.sort()).toEqual(["/in.pbm", "/out.group4", "/out.raw"]);
        expect(retained ? await readFuseFile(fs, "/out.group4") : files.get("/out.group4")).toEqual(input);
        const encoded = retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
        expect(Buffer.from(encoded).toString("hex")).toBe(encodedHex);
        expect(decodeCcittFax(encoded, { Columns: 16, Rows: 4, K: -1, BlackIs1: true })).toEqual(Uint8Array.from(input.subarray(8), byte => byte ^ 255));
        expect(retained ? await readFuseFile(fs, "/in.pbm") : files.get("/in.pbm")).toEqual(input);
    });
}

it("supports synchronous GROUP4 stdout", () => {
    const result = runConvertCliSync(["/in.pbm", "group4:-"], new Map([["/in.pbm", input]]));
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(decodeCcittFax(result.stdoutBytes!, { Columns: 16, Rows: 4, K: -1, BlackIs1: true })).toEqual(Uint8Array.from(input.subarray(8), byte => byte ^ 255));
});

for (const retained of [false, true]) for (const limits of [["memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], ["time", "0"]]) {
    it(`refuses ${limits[0]}=0 without publishing, retained=${retained}`, async () => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map<string, Uint8Array>([["/in.png", input], ["/out.raw", original]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const result = await runConvertCli(["-limit", ...limits, "/in.png", "GROUP4:/out.raw"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")).toEqual(new Uint8Array(original));
    });
}

for (const refusal of ["cpu", "memory", "output", "cancel", "none"] as const) {
    it(`honors ${refusal} during retained encoding and releases reservations`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const original = new TextEncoder().encode("KEEP");
        await writeFuseFile(fs, "/in.png", input);
        await writeFuseFile(fs, "/out.raw", original);
        const controller = new AbortController(), sentinel = new Error(`${refusal} refused GROUP4`);
        let live = 0, publishing = false, checks = 0, outputBytes = 0;
        const publish = fs.publish!.bind(fs);
        vi.spyOn(fs, "publish").mockImplementation((...args) => { publishing = true; return publish(...args); });
        const context: CommandContext = {
            command: "magick", args: ["/in.png", "GROUP4:/out.raw"], fs, cwd: "/", env: {}, signal: controller.signal,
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
            expect(decodeCcittFax(await readFuseFile(fs, "/out.raw"), { Columns: 16, Rows: 4, K: -1, BlackIs1: true })).toEqual(Uint8Array.from(input.subarray(8), byte => byte ^ 255));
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
