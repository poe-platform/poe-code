import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished, vi } from "vitest";

import { createMagickCommand, runConvertCli, runMagickCli } from "./index.js";

// ImageMagick 7.1.2-37 Q16-HDRI recordings, confirmed by an independent canvas model.
const samples: { name: string; input: string; rgba: string }[] = JSON.parse(
    gunzipSync(readFileSync(new URL("./fixtures/dispose-canvas.json.gz", import.meta.url))).toString()
);

for (const retained of [false, true]) {
    it.each(samples)(`disposes each GIF patch at its own offset: $name (retained=${retained})`, async sample => {
        const input = new Uint8Array(Buffer.from(sample.input, "hex"));
        const files = new Map([["/in.gif", input]]);
        const args = ["/in.gif", "-layers", "Dispose", "-format", "%s|%w,%h|%W,%H|%X,%Y|%T|%D;",
            "-write", "info:/out.meta", "+append", "-depth", "8", "RGBA:/out.raw"];
        if (retained) {
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/in.gif", input);
            expect(await runMagickCli(args, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
            expect(Buffer.from(await readFuseFile(filesystem, "/out.raw")).toString("hex")).toBe(sample.rgba);
        } else {
            expect(await runConvertCli(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
            expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(sample.rgba);
        }
    });
}

it("releases disposal canvas memory on success, late refusal, and cancellation", async () => {
    const sample = samples.find(sample => sample.name === "24x18/1231")!;
    const input = new Uint8Array(Buffer.from(sample.input, "hex"));
    let reservations = 0;
    for (const outcome of ["success", "refusal", "cancellation"]) {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.gif", input);
        const controller = new AbortController(), reason = new Error(outcome);
        const stdout = vi.fn(async () => {}), stderr = vi.fn(async () => {});
        const argumentValues = createCommandArguments(["/in.gif", "-layers", "Dispose", "+append", "-depth", "8", "RGBA:/out.raw"]);
        let live = 0, peak = 0, calls = 0;
        const result = createMagickCommand().execute({
            command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
            signal: controller.signal, stdin: (async function* () {})(), stdout: { write: stdout }, stderr: { write: stderr },
            memoryBudget: { reserve(bytes) {
                if (++calls === Math.ceil(reservations / 2)) {
                    if (outcome === "refusal") throw reason;
                    if (outcome === "cancellation") controller.abort(reason);
                }
                live += bytes;
                peak = Math.max(peak, live);
                expect(live).toBeLessThanOrEqual(8 * 1024 * 1024);
                return () => { live -= bytes; };
            } },
        });
        if (outcome === "success") {
            expect(await result).toEqual({ exitCode: 0 });
            expect(Buffer.from(await readFuseFile(filesystem, "/out.raw")).toString("hex")).toBe(sample.rgba);
            reservations = calls;
            expect(reservations).toBeGreaterThan(2);
        } else {
            await expect(result).rejects.toBe(reason);
            await expect(readFuseFile(filesystem, "/out.raw")).rejects.toMatchObject({ code: "ENOENT" });
        }
        expect(peak).toBeGreaterThan(0);
        expect(live).toBe(0);
        expect(stdout).not.toHaveBeenCalled();
        expect(stderr).not.toHaveBeenCalled();
        expect(await readFuseFile(filesystem, "/in.gif")).toEqual(input);
    }
});
