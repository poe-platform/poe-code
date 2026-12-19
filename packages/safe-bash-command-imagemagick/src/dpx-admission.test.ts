import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { decodeImage, type ImageByteStorage } from "@poe-code/image-ast/portable";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { registerInternalYieldCheckpoint } from "safe-bash-contracts/yield";
import type { CommandContext } from "safe-bash-contracts/command";
import { expect, it, onTestFinished } from "vitest";
import { encodeDpxFromStorage } from "./dpx-output.js";
import { createMagickCommand } from "./index.js";

const image = decodeImage(Buffer.from("50360a3320320a3235350aff000000ff000000ffffee00991177245384", "hex"));

for (const mode of ["success", "memory", "cpu", "cancel", "sink"] as const) {
    it(`bounds retained DPX reads and releases memory after ${mode}`, async () => {
        const controller = new AbortController(), reason = new Error(mode);
        let live = 0, peak = 0, reads = 0, chunks = 0, checkpoints = 0;
        const storage: ImageByteStorage & { memoryBudget: NonNullable<CommandContext["memoryBudget"]> } = {
            allocate() { throw new Error("DPX must not allocate pixel storage"); },
            async write() { throw new Error("DPX must not spool encoded pages"); },
            async read(position, length) {
                expect(length).toBeLessThanOrEqual(6144);
                reads++;
                if (mode === "cancel" && reads === 1) setImmediate(() => controller.abort(reason));
                return image.data.subarray(position, position + length);
            },
            memoryBudget: { reserve(bytes) {
                if (mode === "memory") throw reason;
                live += bytes; peak = Math.max(peak, live);
                return () => { live -= bytes; };
            } }
        };
        registerInternalYieldCheckpoint(controller.signal, () => {
            if (++checkpoints === 5 && mode === "cpu") throw reason;
        });
        const run = async () => {
            for await (const chunk of encodeDpxFromStorage({ ...image, position: 0 }, storage, controller.signal, { format: "dpx" })) {
                chunks++;
                expect(chunk.length).toBeLessThanOrEqual(8192);
                if (mode === "sink") throw reason;
            }
        };
        if (mode === "success") {
            await run();
            expect(chunks).toBeGreaterThan(1);
            expect(peak).toBeGreaterThan(8192);
        } else await expect(run()).rejects.toBe(reason);
        if (mode === "memory") expect(reads).toBe(0);
        if (mode === "cpu" || mode === "cancel") expect(chunks).toBeLessThanOrEqual(2);
        expect(live).toBe(0);
    });
}

for (const mode of ["success", "output", "memory", "cpu", "cancel"] as const) {
    it(`preserves DPX command publication and admission (${mode})`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const sentinel = new TextEncoder().encode("keep"), controller = new AbortController();
        await writeFuseFile(fs, "/out", sentinel);
        const reason = Object.assign(new Error(`DPX ${mode} refused`), { name: "BudgetExceededError" });
        let live = 0, charged = 0, checkpoint = 0;
        const context: CommandContext = {
            command: "magick", args: ["xc:red", "dpx:out"], fs, cwd: "/", env: {},
            stdin: (async function* () {})(), signal: controller.signal,
            stdout: { async write() { throw new Error("Unexpected stdout"); } }, stderr: { async write() {} },
            registerCleanup() {},
            memoryBudget: { reserve(bytes) {
                if (bytes === 8192 + 3 * 6144 && mode === "memory") throw reason;
                live += bytes;
                return () => { live -= bytes; };
            } }
        };
        bindFileOutputBudget(context, sink => ({ async write(chunk) {
            charged += chunk.length;
            if (mode === "output" && charged > 8192) throw reason;
            if (mode === "cancel") controller.abort(reason);
            await sink.write(chunk);
        } }));
        registerInternalYieldCheckpoint(controller.signal, () => {
            if (++checkpoint === 20 && mode === "cpu") throw reason;
        });
        const run = createMagickCommand().execute(context);
        if (mode === "success") {
            expect(await run).toEqual({ exitCode: 0 });
            const bytes = await readFuseFile(fs, "/out");
            expect(charged).toBe(bytes.length);
            expect(new DataView(bytes.buffer, bytes.byteOffset).getUint32(0)).toBe(0x53445058);
        } else {
            if (mode === "output") expect(await run).toEqual({ exitCode: 1 });
            else await expect(run).rejects.toBe(reason);
            expect(await readFuseFile(fs, "/out")).toEqual(sentinel);
        }
        expect(live).toBe(0);
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["out"]);
    });
}
