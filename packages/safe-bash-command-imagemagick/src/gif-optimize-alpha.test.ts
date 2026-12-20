import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createRequire } from "node:module";
import { expect, it, onTestFinished } from "vitest";
import { runMagickCli } from "./index.js";
import fixture from "./gif-optimize-alpha-fixture.json" with { type: "json" };

const nativeSharp = createRequire(import.meta.url)("sharp") as typeof import("sharp");

for (const retained of [false, true]) {
    for (const loop of [0, 3]) {
        it.each(fixture.cases)(`preserves GIF palette alpha with $name (retained=${retained}, loop=${loop})`, async recorded => {
            const files = new Map(Object.entries(fixture.files).map(([path, hex]) => [path, new Uint8Array(Buffer.from(hex, "hex"))]));
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            if (retained) for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
            const args = [...recorded.args];
            args[args.indexOf("-loop") + 1] = String(loop);
            const result = await runMagickCli(args, retained ? { filesystem, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const gif = retained ? await readFuseFile(filesystem, "/out.gif") : files.get("/out.gif")!;
            const raw = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
            const meta = retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
            expect(Buffer.from(raw).toString("hex")).toBe(recorded.raw);
            expect(Buffer.from(meta).toString()).toBe(recorded.meta);
            const actual = nativeSharp(gif, { animated: true });
            const expected = nativeSharp(Buffer.from(recorded.gif, "hex"), { animated: true });
            const { width, height, pages, delay } = await expected.metadata();
            expect(await actual.metadata()).toMatchObject({ width, height, pages, delay, loop });
            expect(await actual.ensureAlpha().raw().toBuffer()).toEqual(await expected.ensureAlpha().raw().toBuffer());
            for (const [path, hex] of Object.entries(fixture.files)) {
                const input = retained ? await readFuseFile(filesystem, path) : files.get(path)!;
                expect(Buffer.from(input).toString("hex")).toBe(hex);
            }
        });
    }
}
