import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 OTB bytes and gray-output SHA-256 values.
// Generated from P4 PBM input, independently of the image-ast encoders.
const fixtures = [
  { width: 11, input: Buffer.from("000b0c01a52058e0f040a52058e0f040a52058e0f040a52058e0f040", "hex"),
    sha256: "55c314319c292a137abb00a59aeb1dfcc3a3367ac66213f2cc3635eec46ed76b" },
  { width: 259, input: Buffer.concat([Buffer.from("100103000c01", "hex"),
    Buffer.from(Array.from({ length: 33 * 12 }, (_, i) => i % 33 === 32 ? 160 : (i % 33 * 13 + Math.floor(i / 33) * 29 + 5) % 256))]),
    sha256: "3073be48303ddd682a2750abd7b5f000034daa8fdab8b2cb20c7b1cc5c2e81b8" }
];

  for (const { width, input, sha256 } of fixtures) {
    it(`decodes native ${width}-pixel OTB rows (sync)`, async () => {
      const files = new Map<string, Uint8Array>([["/in.otb", input]]);

      const args = ["/in.otb", "-depth", "8", "gray:/out.raw"];
      {
        expect(runConvertCliSync(args, files))
          .toEqual({ exitCode: 0, stdout: "", stderr: "" });
      }
      const output = files.get("/out.raw")!;
      expect(output.length).toBe(width * 12);
      expect(createHash("sha256").update(output).digest("hex")).toBe(sha256);
    });
  }

// Recorded ImageMagick 7.1.2-35 Q16-HDRI black OTB inputs and exit statuses.
// Packed rows can be complete yet fail native file-size admission.
const compactFixtures = [
  { width: 8, height: 1, hex: "00080101ff", exitCode: 1 },
  { width: 8, height: 3, hex: "00080301ffffff", exitCode: 1 },
  { width: 8, height: 4, hex: "00080401ffffffff", exitCode: 0 },
  { width: 16, height: 4, hex: "00100401ffffffffffffffff", exitCode: 1 },
  { width: 16, height: 7, hex: "00100701ffffffffffffffffffffffffffff", exitCode: 0 },
  { width: 17, height: 4, hex: "00110401ffff80ffff80ffff80ffff80", exitCode: 1 },
  { width: 17, height: 7, hex: "00110701ffff80ffff80ffff80ffff80ffff80ffff80ffff80", exitCode: 0 }
];

for (const mode of ["sync", "buffered", "retained"] as const) {
  it.each(compactFixtures)(`${mode}: matches native compact OTB $width x $height`, async ({ width, height, hex, exitCode }) => {
    const input = Buffer.from(hex, "hex"), original = new TextEncoder().encode("KEEP");
    const files = new Map([["/in.otb", input], ["/out.raw", original]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.otb", input);
    await writeFuseFile(filesystem, "/out.raw", original);
    const args = ["/in.otb", "-depth", "8", "gray:/out.raw"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "buffered" ? files : { filesystem, cwd: "/" });
    expect(result.exitCode).toBe(exitCode);
    expect(result.stdout).toBe("");
    if (exitCode) expect(result.stderr).toContain("insufficient image data in file");
    else expect(result.stderr).toBe("");
    const output = mode === "retained" ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
    expect(output).toEqual(exitCode ? original : new Uint8Array(width * height));
  });

  it(`${mode}: preserves ping metadata for compact OTB`, async () => {
    const input = Buffer.from("00080101ff", "hex"), files = new Map([["/in.otb", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.otb", input);
    const args = ["-ping", "/in.otb", "-format", "%m %w %h", "info:"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "buffered" ? files : { filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stdout: "OTB 8 1", stderr: "" });
  });
}
