import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage, encodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import cases from "./png-default-chromaticity-cases.json" with { type: "json" };
import { runConvertCli, runMagickCli } from "./index.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI inputs, RGBA samples, and cHRM integers.
for (const retained of [false, true]) {
  it.each(cases)(`writes default chromaticity for $name (retained=${retained})`, async fixture => {
    const input = Buffer.from(fixture.input, "hex");
    const files = new Map<string, Uint8Array>([["/in", input]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    if (retained) await writeFuseFile(fs, "/in", input);
    const args = [...fixture.args, "-depth", String(fixture.depth), "-endian", "MSB", "-define", "png:color-type=6", "-write", "/intermediate.png", "/out.png"];
    const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : await runConvertCli(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    for (const path of ["/intermediate.png", "/out.png"]) {
      const output = retained ? await readFuseFile(fs, path) : files.get(path)!;
      const chromaticity = readImageMetadata(output).chromaticity;
      expect(chromaticity).toEqual(Object.fromEntries(["white-point", "red-primary", "green-primary", "blue-primary"].map((name, i) =>
        [name, fixture.chromaticity.slice(i * 2, i * 2 + 2).map(value => value / 100000)])));
      const image = decodeImage(output);
      const samples = image.data16 ? Buffer.alloc(image.data16.length * 2) : Buffer.from(image.data);
      image.data16?.forEach((value, index) => samples.writeUInt16BE(value, index * 2));
      expect(samples.toString("hex")).toBe(fixture.rgba);
    }
    expect(input.toString("hex")).toBe(fixture.input);
  });

  it.each([
    { options: ["-strip"], expected: undefined },
    { options: ["-define", "png:exclude-chunk= cHrM "], expected: undefined },
    { options: ["-define", "png:exclude-chunk=all"], expected: undefined },
    { options: ["-colorspace", "RGB"], expected: undefined },
    { options: ["-colorspace", "Gray"], expected: undefined },
    { options: ["-red-primary", "0.68,0.32"], expected: [0.68, 0.32] },
    { options: ["-set", "gamma", "1"], expected: [0.64, 0.33] }
  ])(`respects PNG settings $options (retained=${retained})`, async ({ options, expected }) => {
    const fixture = cases[0]!;
    const input = Buffer.from(fixture.input, "hex");
    const files = new Map<string, Uint8Array>([["/in", input]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    if (retained) await writeFuseFile(fs, "/in", input);
    const args = [...fixture.args, ...options, "/out.png"];
    const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : await runConvertCli(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = retained ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
    expect(readImageMetadata(output).chromaticity?.["red-primary"]).toEqual(expected);
  });

  it(`does not add default chromaticity to a linear PNG (retained=${retained})`, async () => {
    const decoded = decodeImage(Buffer.from(cases.find(fixture => fixture.name === "png8-none")!.input, "hex"));
    const input = encodeImage({ ...decoded, gamma: 1 }, { format: "png" }).data;
    const files = new Map<string, Uint8Array>([["/in.png", input]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    if (retained) await writeFuseFile(fs, "/in.png", input);
    const args = ["/in.png", "/out.png"];
    const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : await runConvertCli(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = retained ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
    expect(readImageMetadata(output).chromaticity).toBeUndefined();
    expect(decodeImage(output).data).toEqual(decoded.data);
  });

  it(`retains default chromaticity and ICC bytes when attaching a profile (retained=${retained})`, async () => {
    const fixture = cases[0]!;
    const input = Buffer.from(fixture.input, "hex");
    const profile = readFileSync(new URL("./fixtures/icc/srgb.icc", import.meta.url));
    const files = new Map<string, Uint8Array>([["/in", input], ["/srgb.icc", profile]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    if (retained) for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = [...fixture.args, "-profile", "/srgb.icc", "/out.png"];
    const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : await runConvertCli(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = retained ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
    expect(readImageMetadata(output).chromaticity?.["red-primary"]).toEqual([0.64, 0.33]);
    expect(readImageMetadata(output).icc).toEqual(new Uint8Array(profile));
    expect(Buffer.from(decodeImage(output).data).toString("hex")).toBe(fixture.rgba);
  });
}
