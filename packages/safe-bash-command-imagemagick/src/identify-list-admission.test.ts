import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runIdentifyCli, runIdentifyCliSync } from "./index.js";

const frames = ["ff0020", "10ee40", "2040ff"].map(color =>
    Buffer.concat([Buffer.from("P6\n2 2\n255\n"), Buffer.from(color.repeat(4), "hex")]));
const sequence = Buffer.concat(frames);

for (const retained of [false, true]) {
    it.each([1, 4, undefined])(`admits the whole PPM list before formatting (retained=${retained}, limit=%s)`, async limit => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/concat.ppm", sequence);
        const args = [...(limit === undefined ? [] : ["-limit", "list-length", String(limit)]), "-format", "%s:%w:%h:%n;", "PPM:/concat.ppm"];
        const result = retained
            ? await runIdentifyCli(args, { filesystem: fs, cwd: "/" })
            : runIdentifyCliSync(args, new Map([["/concat.ppm", sequence]]));
        expect(result.stdout).toBe(limit === 1 ? "" : "0:2:2:3;1:2:2:3;2:2:2:3;");
        expect(result.exitCode).toBe(limit === 1 ? 1 : 0);
        if (limit === 1) expect(result.stderr).toContain("list-length resource limit");
        else expect(result.stderr).toBe("");
    });

    it(`preserves output from independent files around a failed input (retained=${retained})`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map([["/first.ppm", frames[0]!], ["/last.ppm", frames[2]!]]);
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const args = ["-format", "%f:%s:%w:%h:%n;", "/first.ppm", "/missing.ppm", "/last.ppm"];
        const result = retained ? await runIdentifyCli(args, { filesystem: fs, cwd: "/" }) : runIdentifyCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 1, stdout: "first.ppm:0:2:2:1;last.ppm:0:2:2:1;" });
        expect(result.stderr).toContain("unable to open image '/missing.ppm'");
    });

    it(`preserves earlier output when a later PPM list exceeds its limit (retained=${retained})`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map([["/first.ppm", frames[0]!], ["/concat.ppm", sequence]]);
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const args = ["-limit", "list-length", "2", "-format", "%f:%s:%w:%h:%n;", "/first.ppm", "PPM:/concat.ppm"];
        const result = retained ? await runIdentifyCli(args, { filesystem: fs, cwd: "/" }) : runIdentifyCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 1, stdout: "first.ppm:0:2:2:1;" });
        expect(result.stderr).toContain("list-length resource limit");
    });
}

it("writes no metadata to the output sink for a rejected PPM list", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/concat.ppm", sequence);
    const chunks: Uint8Array[] = [];
    const result = await runIdentifyCli(["-limit", "list-length", "1", "-format", "%s:%w:%h:%n;", "PPM:/concat.ppm"], {
        filesystem: fs, cwd: "/", stdout: { async write(bytes) { chunks.push(bytes.slice()); } }
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("list-length resource limit");
    expect(chunks).toEqual([]);
});
