import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";
import { runConvertCli, runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, MAGICK_THREAD_LIMIT=1, seed 1.
// Authored opaque RGBA16 PAMs and complete recorded native exports, without tolerance.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/sketch-rounding.json.gz", import.meta.url))).toString()) as {
    inputs: Record<string, string>;
    cases: { name: string; size: [number, number]; args: string[]; expected: string }[];
};

it.each(fixture.cases)("sync: preserves sketch rounding for $name", ({ size, args, expected }) => {
    const files = new Map([["/in.pam", Buffer.from(fixture.inputs[size[0]]!, "hex")]]);
    const result = runMagickCliSync(["/in.pam", ...args], files);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(Buffer.from(files.get("/out.meta")!).toString()).toBe(size.join("x"));
    expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(expected);
});

for (const retained of [false, true])
it.each(fixture.cases.filter(({ name }) => name.startsWith("-sketch/17x13/")))(`preserves sketch rounding for $name (retained=${retained})`, async ({ size, args, expected }) => {
    const input = Buffer.from(fixture.inputs[size[0]]!, "hex");
    const files = new Map([["/in.pam", input]]);
    const filesystem = createMemoryFuseFileSystem();
    try {
        await writeFuseFile(filesystem, "/in.pam", input);
        const argv = ["/in.pam", ...args];
        const result = retained ? await runMagickCli(argv, { filesystem, cwd: "/" }) : await runConvertCli(argv, files);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr).toBe("");
        const output = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    } finally { await filesystem.destroy(); }
});
