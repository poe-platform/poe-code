import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runConvertCliSync } from "./index.js";

for (const api of ["sync", "buffered", "retained"] as const) {
    for (const alpha of ["on", "off"]) {
        it.each(["r=>g|b=>r", "r => g | b => r"])(`rejects a missing channel-fx comma without writing output, ${api}, alpha=${alpha}: %s`, async expression => {
            const original = new Uint8Array([1, 2, 3]);
            const files = new Map([["/out.raw", original]]);
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/out.raw", original);
            const args = ["xc:#204080c0", "xc:#80503060", "-alpha", alpha, "-channel-fx", expression,
                "-depth", "8", "-write", "rgba:/new.raw", "rgba:/out.raw"];
            const result = api === "sync" ? runConvertCliSync(args, files)
                : await runConvertCli(args, api === "retained" ? { filesystem, cwd: "/" } : files);
            expect(result.exitCode, result.stderr).toBe(1);
            expect(result.stderr).toContain("channel-fx");
            if (api === "retained") {
                expect(await readFuseFile(filesystem, "/out.raw")).toEqual(original);
                await expect(readFuseFile(filesystem, "/new.raw")).rejects.toMatchObject({ code: "ENOENT" });
            } else {
                expect(files.get("/out.raw")).toEqual(original);
                expect(files.has("/new.raw")).toBe(false);
            }
        });

        it.each([
            { expression: "r=>g,|b=>r", rgb: "802080" },
            { expression: "|r=>g", rgb: "208080" },
        ])(`preserves valid channel-fx source routes, ${api}, alpha=${alpha}: $expression`, async ({ expression, rgb }) => {
            const files = new Map<string, Uint8Array>();
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            const args = ["xc:#204080c0", "xc:#80503060", "-alpha", alpha, "-channel-fx", expression,
                "-depth", "8", "rgba:/out.raw"];
            const result = api === "sync" ? runConvertCliSync(args, files)
                : await runConvertCli(args, api === "retained" ? { filesystem, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const output = api === "retained" ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
            expect(Buffer.from(output).toString("hex")).toBe(rgb + (alpha === "on" ? "c0" : "ff"));
        });
    }
}
