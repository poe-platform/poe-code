import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";

import { runConvertCli, runConvertCliSync, runMontageCli, runMontageCliSync } from "./index.js";
import cases from "./fixtures/annotation-rotation-gravity.json" with { type: "json" };

const font = new Uint8Array(readFileSync(new URL("./fixtures/DejaVuSans.ttf", import.meta.url)));

// Native ImageMagick 7.1.2-35 Q16-HDRI with the checked-in DejaVuSans font.
for (const command of ["convert", "montage"] as const) for (const mode of ["sync", "buffered", "retained"] as const) {
    it.each(cases)(`${command} ${mode}: rotates $name around its gravity anchor`, async ({ options, geometry, text, hash }) => {
        const args = ["-size", "128x128", "xc:white", "-font", "/font.ttf", "-pointsize", "24", "-fill", "black",
            ...options, "-annotate", geometry, text];
        const retained = mode === "retained";
        if (command === "montage") args.push("-tile", "1x1", "-geometry", "+0+0");
        args.push("-depth", "8", "rgb:/out");
        const files = new Map([["/font.ttf", font]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/font.ttf", font);
        const runSync = command === "convert" ? runConvertCliSync : runMontageCliSync;
        const run = command === "convert" ? runConvertCli : runMontageCli;
        const result = mode === "sync" ? runSync(args, files)
            : await run(args, retained ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const output = retained ? await readFuseFile(filesystem, "/out") : files.get("/out")!;
        expect(output.length).toBe(128 * 128 * 3);
        expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
    });

    it.each(["missing", "invalid", "reset"])(`${command} ${mode}: handles %s annotation fonts without losing output`, async kind => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/out", original]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/out", original);
        if (kind === "invalid") {
            files.set("/font.ttf", original);
            await writeFuseFile(filesystem, "/font.ttf", original);
        }
        const args = ["-size", "32x32", "xc:white", "-font", "/font.ttf", ...(kind === "reset" ? ["+font"] : []),
            "-gravity", "center", "-annotate", "25", "QA", ...(command === "montage" ? ["-tile", "1x1", "-geometry", "+0+0"] : []),
            "-depth", "8", "rgb:/out"];
        const runSync = command === "convert" ? runConvertCliSync : runMontageCliSync;
        const run = command === "convert" ? runConvertCli : runMontageCli;
        const result = mode === "sync" ? runSync(args, files)
            : await run(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        const output = mode === "retained" ? await readFuseFile(filesystem, "/out") : files.get("/out")!;
        if (kind === "reset") {
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            expect(output.length).toBe(32 * 32 * 3);
        } else {
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("unable to read font");
            expect(output).toEqual(original);
        }
    });

}
