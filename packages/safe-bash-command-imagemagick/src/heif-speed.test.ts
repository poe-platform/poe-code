import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";
import cases from "./heif-speed-cases.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 / magick-wasm 0.0.47, quality 75, speeds 1 and 8.
// Compare decoded pixels; compressed bytes can change between encoder versions.
for (const fixture of cases) for (const retained of [false, true]) {
  it(`honors AVIF speed for ${fixture.name}, retained=${retained}`, async () => {
    const reference = fixture.referenceAvif.map(hex => decodeImage(Buffer.from(hex, "hex")).data);
    expect(reference[0]).not.toEqual(reference[1]);
    const pixels: Uint8Array[] = [];
    for (const speed of ["1", "8", undefined]) {
      const files = new Map<string, Uint8Array>([["/in.pam", Buffer.from(fixture.pam, "hex")]]);
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      if (retained) await writeFuseFile(filesystem, "/in.pam", files.get("/in.pam")!);
      const args = ["/in.pam", "-quality", "75", ...(speed === undefined ? [] : ["-define", `heic:speed=${speed}`]), "/out.avif"];
      const result = retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files);
      expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      const decoded = decodeImage(retained ? await readFuseFile(filesystem, "/out.avif") : files.get("/out.avif")!);
      expect(decoded).toMatchObject({ width: 16, height: 16 });
      pixels.push(decoded.data);
    }
    expect(pixels[0]).not.toEqual(pixels[1]);
    expect(pixels[2]).toEqual(pixels[1]);
  });
}

for (const retained of [false, true]) {
  it(`keeps speed local to each write, retained=${retained}`, async () => {
    const files = new Map<string, Uint8Array>([["/in.pam", Buffer.from(cases[1]!.pam, "hex")]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    if (retained) await writeFuseFile(filesystem, "/in.pam", files.get("/in.pam")!);
    const args = ["/in.pam", "-quality", "75", "-define", "heic:speed=1", "-write", "/slow.avif", "+define", "heic:speed", "/default.avif"];
    expect(await runConvertCli(args, retained ? { filesystem, cwd: "/" } : files))
      .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const pixels = await Promise.all(["/slow.avif", "/default.avif"].map(async path =>
      decodeImage(retained ? await readFuseFile(filesystem, path) : files.get(path)!).data));
    expect(pixels[0]).not.toEqual(pixels[1]);
  });

  it(`rejects unsupported speeds without replacing output, retained=${retained}`, async () => {
    const files = new Map<string, Uint8Array>([["/in.pam", Buffer.from(cases[0]!.pam, "hex")], ["/out.avif", Uint8Array.of(42)]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    if (retained) for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    for (const speed of ["-1", "10", "invalid"]) {
      const result = await runConvertCli(["/in.pam", "-define", `heic:speed=${speed}`, "/out.avif"], retained ? { filesystem, cwd: "/" } : files);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("speed must be an integer from 0 to 9");
      expect(retained ? await readFuseFile(filesystem, "/out.avif") : files.get("/out.avif")).toEqual(Uint8Array.of(42));
    }
  });
}
