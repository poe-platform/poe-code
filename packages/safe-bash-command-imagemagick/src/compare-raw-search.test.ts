import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import reference from "./compare-raw-search.json" with { type: "json" };
import { runCompareCli, runCompareCliSync } from "./index.js";

for (const mode of ["sync", "map", "retained"] as const) {
    for (const fixture of reference.cases) {
        it(`${mode} matches native raw output for ${fixture.name}`, async () => {
            const files = new Map(Object.entries(reference.inputs).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            if (mode === "retained") for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
            const result = mode === "sync" ? runCompareCliSync(fixture.args, files)
                : await runCompareCli(fixture.args, mode === "retained" ? { filesystem, cwd: "/" } : files);
            expect(result).toMatchObject(fixture.result);
            const names = mode === "retained"
                ? (await readFuseDirectory(filesystem, "/")).map(entry => `/${new TextDecoder().decode(entry.name)}`)
                : [...files.keys()];
            expect(names.filter(path => path.startsWith("/out")).sort()).toEqual(Object.keys(fixture.outputs).sort());
            for (const [path, hex] of Object.entries(fixture.outputs)) {
                const bytes = mode === "retained" ? await readFuseFile(filesystem, path) : files.get(path)!;
                expect(Buffer.from(bytes).toString("hex")).toBe(hex);
            }
        });
    }
}

for (const retained of [false, true]) {
    it(`honors numbered raw paths with each image's depth (retained=${retained})`, async () => {
        const fixture = reference.cases[0]!;
        const files = new Map(Object.entries(reference.inputs).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        if (retained) for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        expect(await runCompareCli([...fixture.args.slice(0, -1), "RGBA:/out-%02d.raw"], retained ? { filesystem, cwd: "/" } : files)).toMatchObject(fixture.result);
        const expected = Buffer.from(fixture.outputs["/out.raw"], "hex");
        for (const [path, bytes] of [["/out-00.raw", expected.subarray(0, 24)], ["/out-01.raw", expected.subarray(24)]] as const) {
            expect(Buffer.from(retained ? await readFuseFile(filesystem, path) : files.get(path)!)).toEqual(bytes);
        }
    });
}
