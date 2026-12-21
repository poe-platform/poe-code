import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished } from "vitest";
import { createConvertCommand } from "./index.js";

it.each(["complete", "memory refusal", "work refusal", "cancel"])("accounts for Kuwahara reuse through command %s", async outcome => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const input = Buffer.concat([Buffer.from("P6\n17 13\n255\n"), Buffer.from(Uint8Array.from({ length: 17 * 13 * 3 }, (_, i) => i * 37 % 256))]);
    const original = new TextEncoder().encode("original destination");
    await writeFuseFile(fs, "/in.ppm", input);
    await writeFuseFile(fs, "/out.ppm", original);
    const controller = new AbortController(), reason = new Error(outcome);
    let live = 0, cacheReservations = 0, cacheLive = false, work = 0;
    const run = createConvertCommand().execute({
        command: "convert", args: createCommandArguments(["/in.ppm", "-kuwahara", "3x0", "/out.ppm"]).args,
        cwd: "/", env: {}, fs, stdin: (async function* () {})(), signal: controller.signal,
        stdout: { write: async () => {} }, stderr: { write: async () => {} },
        memoryBudget: { reserve(bytes) {
            const cache = bytes === 20 * 16 * 16;
            if (cache) {
                cacheReservations++;
                if (outcome === "memory refusal") throw reason;
                cacheLive = true;
            }
            live += bytes;
            return () => { live -= bytes; if (cache) cacheLive = false; };
        } },
        checkBudget() {
            if (cacheLive && ++work === 20) {
                if (outcome === "work refusal") throw reason;
                if (outcome === "cancel") controller.abort(reason);
            }
        },
    });
    if (outcome === "complete") {
        expect(await run).toEqual({ exitCode: 0 });
        expect(await readFuseFile(fs, "/out.ppm")).not.toEqual(original);
        expect(work).toBeGreaterThan(20);
    } else {
        await expect(run).rejects.toBe(reason);
        expect(await readFuseFile(fs, "/out.ppm")).toEqual(original);
    }
    expect(cacheReservations).toBe(1);
    expect(cacheLive).toBe(false);
    expect(live).toBe(0);
    expect(await readFuseFile(fs, "/in.ppm")).toEqual(new Uint8Array(input));
});
