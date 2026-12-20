import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import * as raster from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished, vi } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";

vi.hoisted(() => vi.resetModules());
vi.mock("@poe-code/image-ast/portable", { spy: true });

// Nontrivial alpha samples expose quantization even at the highest lossy quality.
const rgba = Buffer.from("0d33590354586a209b7d7b3de2a28c5a29c79d7770ecae94b711bfb1fe36d0ce455be1eb8c80f208d3a503251aca144261ef255fa814367cef394799365e58b67d8369d3c4a87af00bcd8b0d52f29c2a9917ad47e03cbe642761cf816e86e09eb5abf1bbfcd002d843f513f58a1a2412d13f352f1864464c5f895769a6ae6886edd379a334f88ac07b1d9bddc242acfa0967bd17508cce3497b1df51ded6f06e25fb018b6c2012a8b34523c5fa6a34e2418f45ff88b4561ccfd9673916fe7856", "hex");
const input = Buffer.concat([Buffer.from("P7\nWIDTH 8\nHEIGHT 6\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), rgba]);

for (const format of ["heic", "heif"] as const) for (const retained of [false, true]) for (const copy of [false, true]) {
  it(`preserves quality 100 alpha in ${format}, retained=${retained}, copy=${copy}`, async () => {
    const files = new Map<string, Uint8Array>([["/in.pam", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.pam", input);
    const buffered = vi.mocked(raster.encodeImage).mockClear();
    const stored = vi.mocked(raster.encodeStoredImage).mockClear();
    const direct = vi.mocked(raster.tryImageFile).mockClear();
    const result = await (retained ? runMagickCli : runConvertCli)(
      ["/in.pam", "-quality", "100", ...(copy ? ["-write", `/copy.${format}`] : []), `/out.${format}`],
      retained ? { filesystem, cwd: "/" } : files
    );
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    for (const path of [...(copy ? [`/copy.${format}`] : []), `/out.${format}`]) {
      const bytes = retained ? await readFuseFile(filesystem, path) : files.get(path)!;
      const decoded = raster.decodeImage(bytes);
      expect(decoded).toMatchObject({ width: 8, height: 6, hasAlpha: true });
      expect([...decoded.data].filter((_, index) => index % 4 === 3)).toEqual([...rgba].filter((_, index) => index % 4 === 3));
    }
    const options = retained ? (copy ? stored.mock.calls : direct.mock.calls).map(call => call[3]) : buffered.mock.calls.map(call => call[1]);
    expect(options.filter(option => option?.format === format)).toEqual([
      ...(copy ? [expect.objectContaining({ quality: 100, lossless: true })] : []),
      expect.objectContaining({ quality: 100, lossless: true })
    ]);
  });
}

for (const retained of [false, true]) {
  it(`keeps quality 75 HEIF and AVIF lossy, retained=${retained}`, async () => {
    const files = new Map<string, Uint8Array>([["/in.pam", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.pam", input);
    const buffered = vi.mocked(raster.encodeImage).mockClear();
    const stored = vi.mocked(raster.encodeStoredImage).mockClear();
    const result = await runConvertCli(["/in.pam", "-quality", "75", "-write", "/out.heic", "-write", "/out.heif", "/out.avif"], retained ? { filesystem, cwd: "/" } : files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const options = retained ? stored.mock.calls.map(call => call[3]) : buffered.mock.calls.map(call => call[1]);
    for (const format of ["heic", "heif", "avif"]) {
      const encoding = options.find(option => option?.format === format);
      expect(encoding?.quality).toBe(75);
      expect(encoding?.lossless ?? false).toBe(false);
    }
  });
}
