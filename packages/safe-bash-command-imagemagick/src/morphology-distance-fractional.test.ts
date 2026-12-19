import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runConvertCliSync } from "./index.js";
import reference from "./morphology-distance-fractional.json" with { type: "json" };

for (const retained of [false, true])
it.each(reference.cases)(`preserves fractional distance samples: $name (retained=${retained})`, async ({ fixture, channel, kernel, expected }) => {
    const input = Buffer.from(reference.fixtures[fixture as keyof typeof reference.fixtures], "hex");
    const args = ["/in.pam", "-channel", channel, "-morphology", "Distance", kernel, "-depth", "16", "-endian", "MSB", "rgba:/out.raw"];
    const files = new Map<string, Uint8Array>([["/in.pam", input]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    if (retained) await writeFuseFile(fs, "/in.pam", input);
    const result = retained ? await runConvertCli(args, { filesystem: fs, cwd: "/" }) : runConvertCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const actual = retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
    expect(Buffer.from(actual).toString("hex")).toBe(expected);
});

it("retains fractional distances across rows and storage chunks", async () => {
    const width = 1025, height = 2, input = Buffer.alloc(width * height * 8, 255);
    input.writeUInt16BE(0, (width - 1) * 8);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.raw", input);
    const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file distance I/O forbidden"); };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = await runConvertCli(["-size", `${width}x${height}`, "-depth", "16", "-endian", "MSB", "rgba:/in.raw",
        "-channel", "R", "-morphology", "Distance", "Manhattan:1,0.5", "rgba:/out.raw"], { filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const expected = Buffer.from(input);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
        expected.writeUInt16BE(Math.round((width - 1 - x + y) * 0.5), (y * width + x) * 8);
    expect(Buffer.from(await readFuseFile(fs, "/out.raw"))).toEqual(expected);
});
