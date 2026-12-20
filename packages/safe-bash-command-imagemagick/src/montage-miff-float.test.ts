import { createHash } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runMagickCli, runMagickCliSync } from "./index.js";
import fixture from "./fixtures/montage-miff-float.json" with { type: "json" };

for (const retained of [false, true])
for (const format of ["default", "floating-point", "unsigned", "reset"] as const)
it(`writes native montage MIFF samples (${format}, retained=${retained})`, async () => {
    const files = new Map(Object.entries(fixture.files).map(([name, hex]) => [name, Buffer.from(hex, "hex")]));
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [name, bytes] of files) await writeFuseFile(filesystem, name, bytes);
    const input = retained ? { filesystem, cwd: "/" } : files;
    const defines = format === "default" ? [] : format === "reset"
        ? ["-define", "quantum:format=unsigned", "+define", "quantum:format"]
        : ["-define", `quantum:format=${format}`];
    const args = [...fixture.args.slice(0, -1), ...defines, fixture.args.at(-1)!];
    const result = retained ? await runMagickCli(args, input) : runMagickCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const bytes = retained ? await readFuseFile(filesystem, "/sheet.miff") : files.get("/sheet.miff")!;
    expect(Buffer.from(bytes).includes(Buffer.from("quantum:format=floating-point"))).toBe(format !== "unsigned");
    expect(await runMagickCli(fixture.exportArgs, input)).toMatchObject({ exitCode: 0, stderr: "" });
    const raw = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
    const metadata = retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
    const expected = fixture.expected[format === "unsigned" ? "unsigned" : "floating-point"];
    expect(createHash("sha256").update(raw).digest("hex")).toBe(expected.sha256);
    expect(Buffer.from(metadata).toString("hex")).toBe(expected.metadata);
    expect(Array.from({ length: 4 }, (_, index) => Buffer.from(raw).readUInt16BE(index * 2)))
        .toEqual(format === "unsigned" ? [4626, 13364, 22102, 65535] : [4628, 13368, 22096, 65535]);
});
