import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Independently authored direct-color TIM fixtures qualified with ImageMagick 7.1.2-35.
const fixtures = [
    { hex: "10000000020000001400000000000000020002001f00e003007cff7f", rgba: "ff0000ff00ff00ff0000ffffffffffff" },
    { hex: "1000000003000000180000000000000003000200ff000000ff000000ff112233", rgba: "ff0000ff00ff00ff0000ffff112233ff" }
];
for (const retained of [false, true]) {
    for (const fixture of fixtures) it(`reads TIM ${fixture.hex} (retained=${retained})`, async () => {
        const bytes = Buffer.from(fixture.hex, "hex"), before = Buffer.from(bytes);
        const files = new Map([["/in.png", bytes], ["/in.tim", bytes]]);
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.png", bytes); await writeFuseFile(filesystem, "/in.tim", bytes);
        for (const input of ["TIM:/in.png", "tim:/in.png", "/in.tim"]) {
            const args = [input, "-depth", "8", "RGBA:/out.raw"];
            expect(retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
            const output = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
            expect(Buffer.from(output).toString("hex")).toBe(fixture.rgba);
            const identify = ["-format", "%m %w %h", input];
            expect(retained ? await runIdentifyCli(identify, { filesystem, cwd: "/" }) : runIdentifyCliSync(identify, files))
                .toMatchObject({ exitCode: 0, stdout: "TIM 2 2", stderr: "" });
        }
        for (const path of ["/in.png", "/in.tim"]) {
            expect(Buffer.from(retained ? await readFuseFile(filesystem, path) : files.get(path)!)).toEqual(before);
        }
    });
    it(`preserves output when TIM limits are exhausted (retained=${retained})`, async () => {
        const bytes = Buffer.from(fixtures[0]!.hex, "hex"), sentinel = Uint8Array.of(42);
        const files = new Map<string, Uint8Array>([["/in.png", bytes], ["/out.raw", sentinel]]);
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.png", bytes); await writeFuseFile(filesystem, "/out.raw", sentinel);
        for (const limits of [["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], ["-limit", "time", "0"]]) {
            const args = [...limits, "TIM:/in.png", "-depth", "8", "RGBA:/out.raw"];
            const result = retained ? await runConvertCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain(`${limits[1] === "time" ? "time" : retained ? "disk" : "memory"} resource limit exceeded`);
            expect(retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")).toEqual(sentinel);
        }
    });
}
it("releases retained TIM storage on success, refusal, malformed input, and cancellation", async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    const bytes = Buffer.from(fixtures[0]!.hex, "hex"), sentinel = Uint8Array.of(42);
    for (const outcome of ["success", "refusal", "malformed", "cancel"]) {
        const input = Buffer.from(bytes);
        if (outcome === "malformed") input[8] = 19;
        await writeFuseFile(filesystem, "/in.tim", input);
        await writeFuseFile(filesystem, "/out.raw", sentinel);
        const controller = new AbortController(), reason = new Error(`TIM ${outcome}`);
        let live = 0, calls = 0;
        const memoryBudget = { reserve(size: number) {
            calls++;
            if (calls === 2 && outcome === "refusal") throw reason;
            live += size;
            if (calls === 2 && outcome === "cancel") controller.abort(reason);
            return () => { live -= size; };
        } };
        const result = runConvertCli(["/in.tim", "-depth", "8", "RGBA:/out.raw"], { filesystem, cwd: "/", memoryBudget }, undefined, controller.signal);
        if (outcome === "refusal" || outcome === "cancel") await expect(result).rejects.toBe(reason);
        else expect(await result).toMatchObject({ exitCode: outcome === "success" ? 0 : 1 });
        expect(calls).toBeGreaterThan(0);
        expect(live).toBe(0);
        expect(Buffer.from(await readFuseFile(filesystem, "/out.raw"))).toEqual(outcome === "success" ? Buffer.from(fixtures[0]!.rgba, "hex") : Buffer.from(sentinel));
        expect(Buffer.from(await readFuseFile(filesystem, "/in.tim"))).toEqual(input);
    }
});
