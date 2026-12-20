import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createRequire } from "node:module";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";
import fixture from "./gif-optimized-black-fixture.json" with { type: "json" };

const nativeSharp = createRequire(import.meta.url)("sharp") as typeof import("sharp");

for (const retained of [false, true]) {
    it.each([2, 3, 4, 5])(`preserves transparent and opaque black after %i Previous frames (retained=${retained})`, async previous => {
        const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const args = [...fixture.args];
        const extra = Array.from({ length: previous - 2 }, (_, i) => [
            "(", "-size", "1x1", "-delay", String(i + 5), "-dispose", "Previous",
            i % 2 ? "xc:yellow" : "xc:blue", "-repage", "4x3+2+1", ")"
        ]).flat();
        args.splice(args.lastIndexOf("("), 0, ...extra);
        const result = retained
            ? await runMagickCli(args, { filesystem, cwd: "/" })
            : await runConvertCli(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const output = retained ? await readFuseFile(filesystem, "/out.gif") : files.get("/out.gif")!;
        if (previous === 2) {
            const raw = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
            const meta = retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
            expect(Buffer.from(raw).toString("hex")).toBe(fixture.raw);
            expect(Buffer.from(meta).toString()).toBe(fixture.meta);
        }
        const decoded = nativeSharp(output, { animated: true });
        expect(await decoded.metadata()).toMatchObject({ width: 4, height: 3 * (previous + 2), delay: [40, ...Array.from({ length: previous }, (_, i) => (i + 3) * 10), 100], loop: 4 });
        const recorded = Buffer.from(fixture.playback, "hex");
        const frames = [recorded.subarray(0, 48), ...Array.from({ length: previous }, (_, i) => recorded.subarray((1 + i % 2) * 48, (2 + i % 2) * 48)), recorded.subarray(144)];
        expect(await decoded.ensureAlpha().raw().toBuffer()).toEqual(Buffer.concat(frames));
        const patch = decodeImage(output, { page: previous + 1, coalesce: false });
        expect(patch).toMatchObject({ width: 2, height: 2, virtualCanvas: { x: 2, y: 0 } });
        expect([...patch.data]).toEqual([0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 0]);
    });

    it.each(["Optimize", "OptimizeFrame"])(`preserves direct GIF playback with explicit transparent color and %s (retained=${retained})`, async method => {
        const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const args = [...fixture.args.slice(0, fixture.args.indexOf("-layers")),
            "-transparent-color", "cyan", ...(method === "OptimizeFrame" ? ["-coalesce"] : []), "-layers", method, "/out.gif"];
        expect(retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files))
            .toMatchObject({ exitCode: 0, stderr: "" });
        const output = retained ? await readFuseFile(filesystem, "/out.gif") : files.get("/out.gif")!;
        const decoded = nativeSharp(output, { animated: true });
        expect(await decoded.metadata()).toMatchObject({ delay: [40, 30, 40, 100], loop: 4 });
        expect(await decoded.ensureAlpha().raw().toBuffer()).toEqual(Buffer.from(fixture.playback, "hex"));
    });
}
