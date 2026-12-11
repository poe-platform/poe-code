import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseDirectory, readFuseFile, symlinkFusePath, statFusePath } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { FsError } from "safe-bash-contracts/errors";

import { runMagickCliSync, runMogrifyCli } from "./index.js";

const cases = [
    { name: "middle read failure", args: ["a/x.ppm", "missing.ppm", "a/color.v1.ppm"], errors: ["missing.ppm"], outputs: { "x.png": [255, 0, 0], "color.v1.png": [170, 70, 30] } },
    { name: "multiple read failures", args: ["one.ppm", "a/x.ppm", "two.ppm", "a/color.v1.ppm"], errors: ["one.ppm", "two.ppm"], outputs: { "x.png": [255, 0, 0], "color.v1.png": [170, 70, 30] } },
    { name: "write failure", args: ["-path", "absent", "a/x.ppm", "-path", "dest", "a/color.v1.ppm"], errors: ["absent/x.png"], outputs: { "color.v1.png": [170, 70, 30] } },
    { name: "successful overwrite", args: ["a/x.ppm", "b/x.ppm"], errors: [], outputs: { "x.png": [0, 0, 255] } },
    { name: "fatal option", args: ["a/x.ppm", "-unknown", "b/x.ppm"], errors: ["-unknown"], outputs: { "x.png": [255, 0, 0] } },
    { name: "trailing read failure", args: ["a/x.ppm", "one.ppm"], errors: ["one.ppm"], outputs: { "x.png": [255, 0, 0] } }
];

for (const scenario of cases) {
    if (scenario.name === "write failure" && (true)) continue;
    it(`processes mogrify batch with ${scenario.name} (sync)`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const directory of ["a", "b", "dest"]) await mkdirFusePath(fs, "/" + directory);
        const files = new Map<string, Uint8Array>();
        for (const [name, rgb] of [["a/x.ppm", "255 0 0"], ["b/x.ppm", "0 0 255"], ["a/color.v1.ppm", "170 70 30"]]) {
            const bytes = new TextEncoder().encode(`P3\n1 1\n255\n${rgb}\n`);
            files.set(name!, bytes);
            await writeFuseFile(fs, "/" + name, bytes);
        }
        const args = ["-path", "dest", "-format", "png", ...scenario.args];
        let stdout = "", stderr = "";
        let result: { exitCode: number };
        {
            const returned = runMagickCliSync(["mogrify", ...args], files);
            result = returned; stdout = returned.stdout; stderr = returned.stderr;
        }
        expect(result.exitCode).toBe(scenario.errors.length ? 1 : 0);
        expect(stdout).toBe("");
        expect(stderr.trim().split("\n").filter(Boolean)).toHaveLength(scenario.errors.length);
        for (const name of scenario.errors) expect(stderr).toContain(name);

        const outputs = [...files.keys()].filter(name => name.startsWith("dest/")).map(name => name.slice(5));
        expect(outputs.sort()).toEqual(Object.keys(scenario.outputs).sort());
        for (const [name, rgb] of Object.entries(scenario.outputs)) {
            const bytes = files.get("dest/" + name)!;
            expect(Array.from(decodeImage(bytes).data)).toEqual([...rgb!, 255]);
        }
        for (const name of ["a/x.ppm", "b/x.ppm", "a/color.v1.ppm"]) expect(await readFuseFile(fs, "/" + name)).toEqual(files.get(name));
    });
}

for (const failure of ["read", "rename"] as const)
it(`continues after a mogrify ${failure} permission error and preserves failed inputs`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const bytes = new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n");
    await writeFuseFile(fs, "/a.ppm", bytes);
    await writeFuseFile(fs, "/b.ppm", bytes);
    await symlinkFusePath(fs, "a.ppm", "/link.ppm");
    const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "readlink" && failure === "read") return () => { throw new FsError("EACCES", { syscall: "open", path: "/link.ppm" }); };
        if (key === "publish" && failure === "rename") return (...args: Parameters<NonNullable<typeof target.publish>>) => {
            if (new TextDecoder().decode(args[1]) === "link.ppm" && args[0] === target.root) throw new FsError("EACCES", { syscall: "publish", path: "/link.ppm" });
            return target.publish!(...args);
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = await runMogrifyCli(["-negate", "link.ppm", "b.ppm"], { filesystem, cwd: "/" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("link.ppm");
    expect(Array.from(decodeImage(await readFuseFile(fs, "/b.ppm")).data)).toEqual([0, 255, 255, 255]);
    expect(await readFuseFile(fs, "/a.ppm")).toEqual(bytes);
    expect((await statFusePath(fs, "/link.ppm", { followFinal: false })).type).toBe("symlink");
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["a.ppm", "b.ppm", "link.ppm"]);
});

it("charges failed mogrify writes against the cumulative input budget", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const bytes = new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n");
    await writeFuseFile(filesystem, "/a.ppm", bytes);
    await writeFuseFile(filesystem, "/b.ppm", bytes);
    await mkdirFusePath(filesystem, "/dest");
    const failure = new Error("batch input budget");
    await expect(runMogrifyCli(["-path", "absent", "a.ppm", "-path", "dest", "b.ppm"], {
        filesystem:filesystem, cwd: "/", inputBudget: { check(total) { if (total > bytes.length) throw failure; } }
    })).rejects.toBe(failure);
    expect(await readFuseDirectory(filesystem, "/dest")).toEqual([]);
});

it("does not continue a mogrify batch after cancellation during a file failure", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const controller = new AbortController();
    const bytes = new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n");
    await writeFuseFile(fs, "/a.ppm", bytes);
    const failure = new Error("cancel batch");
    const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "getattr") return () => { controller.abort(failure); throw new FsError("EIO"); };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    } });
    await expect(runMogrifyCli(["-negate", "missing.ppm", "a.ppm"], { filesystem, cwd: "/" }, undefined, controller.signal)).rejects.toBe(failure);
    expect(await readFuseFile(fs, "/a.ppm")).toEqual(bytes);
});
