import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runMagickCli } from "./index.js";

it.each(["success", "cancel", "refuse"] as const)("releases analysis working memory on %s", async outcome => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const original = new TextEncoder().encode("keep");
    await writeFuseFile(filesystem, "/out.meta", original);
    const controller = new AbortController(), sentinel = new Error(outcome);
    let live = 0, analysisReservations = 0;
    const memoryBudget = { reserve(bytes: number) {
        if (bytes === 5 * 16384) {
            analysisReservations++;
            if (outcome === "refuse") throw sentinel;
            if (outcome === "cancel") controller.abort(sentinel);
        }
        live += bytes;
        return () => { live -= bytes; };
    } };
    const result = runMagickCli(["-size", "33x33", "xc:red", "-process", "analyze", "-format",
        "%[filter:brightness.mean]|%[filter:saturation.mean]", "info:/out.meta"],
        { filesystem, cwd: "/", memoryBudget }, undefined, controller.signal);
    if (outcome === "success") {
        await expect(result).resolves.toEqual({ exitCode: 0, stdout: "", stderr: "" });
        expect(new TextDecoder().decode(await readFuseFile(filesystem, "/out.meta"))).toBe("32767.5|65535");
    } else {
        if (outcome === "cancel") await expect(result).rejects.toBe(sentinel);
        else await expect(result).resolves.toEqual({ exitCode: 1, stdout: "", stderr: "magick: refuse\n" });
        expect(await readFuseFile(filesystem, "/out.meta")).toEqual(original);
    }
    expect(analysisReservations).toBe(1);
    expect(live).toBe(0);
});
