import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runCompositeCli } from "./index.js";
import reference from "./blend-negative-weights.json" with { type: "json" };

// Recorded Q16-HDRI bytes cover positive controls and signed destination weights,
// including fully transparent sources and input samples with all 16 bits retained.
const cases = [
    ...reference.cases,
    ...reference.cases.filter(({ name }) => name.endsWith("/overfull")).map(test => ({
        ...test, name: `${test.name}/explicit`, args: test.args.map(arg => arg === "125" ? "125x-25" : arg),
    })),
];

for (const retained of [false, true]) {
    it.each(cases)(`$name matches recorded native RGBA (retained=${retained})`, async ({ args, hex }) => {
        const files = new Map(Object.entries(reference.inputs).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        if (retained) for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);

        expect(await runCompositeCli(args, retained ? { filesystem, cwd: "/" } : files))
            .toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
}
