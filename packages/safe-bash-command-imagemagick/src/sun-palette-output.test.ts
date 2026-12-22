import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

import fixture from "../../image-ast/src/fixtures/sun-palette-output.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI; RGBA independently recorded with ffmpeg.
const input = Buffer.from(fixture.case.files["/in.pam"], "hex");
const rgba = Buffer.from(fixture.expectedRGBA, "hex");

for (const mode of ["sync", "buffered", "retained"] as const) {
  it.each([8, 7])(`writes indexed color Sun rows (${mode}, width %i)`, async width => {
    const args = ["/in.pam", "-type", "Palette", ...(width === 7 ? ["-crop", "7x2+0+0", "+repage"] : []), "/out.sun"];
    const files = new Map<string, Uint8Array>([["/in.pam", input]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.pam", input);
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    const bytes = mode === "retained" ? await readFuseFile(fs, "/out.sun") : files.get("/out.sun")!;
    const header = new DataView(bytes.buffer, bytes.byteOffset, 32);
    const native = Buffer.from(fixture.native[1] as string, "hex");
    expect(Array.from({ length: 8 }, (_, i) => header.getUint32(i * 4))).toEqual(
      Array.from({ length: 8 }, (_, i) => i === 1 ? width : native.readUInt32BE(i * 4)));
    expect(bytes.length).toBe(60);
    const colors = header.getUint32(28) / 3, start = 32 + colors * 3;
    const stride = width + width % 2;
    const palette = Array.from({ length: colors }, (_, i) => [bytes[32 + i], bytes[32 + colors + i], bytes[32 + colors * 2 + i], 255]);
    expect(palette).toEqual(expect.arrayContaining(Array.from({ length: colors }, (_, i) =>
      [native[32 + i], native[32 + colors + i], native[32 + colors * 2 + i], 255])));
    // Read planar RGB entries and row indices independently of the production decoder.
    for (let y = 0; y < 2; y++) {
      for (let x = 0; x < width; x++) {
        expect(palette[bytes[start + y * stride + x]!]).toEqual([...rgba.subarray((y * 8 + x) * 4, (y * 8 + x + 1) * 4)]);
      }
      if (width % 2) expect(bytes[start + y * stride + width]).toBe(0);
    }
  });

  it(`preserves output when the caller pixel ceiling is exceeded (${mode})`, async () => {
    const original = new TextEncoder().encode("KEEP"), files = new Map<string, Uint8Array>([["/in.pam", input], ["/out.sun", original]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["-limit", "area", "15", "-limit", "disk", "0", "/in.pam", "-type", "Palette", "/out.sun"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("resource limit");
    expect(mode === "retained" ? await readFuseFile(fs, "/out.sun") : files.get("/out.sun")).toEqual(original);
  });
}

it("preserves output when configured or caller input bytes are exceeded", async () => {
  const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode("KEEP");
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.pam", input);
  await writeFuseFile(fs, "/out.sun", original);
  const context = { command: "magick", args: createCommandArguments(["/in.pam", "-type", "Palette", "/out.sun"]).args,
    cwd: "/", env: {}, fs, stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { write: async () => {} }, stderr: { write: async () => {} } };
  await expect(createMagickCommand({ limits: { maxInputBytes: input.length - 1 } }).execute(context)).rejects.toThrow("input byte limit");
  await expect(createMagickCommand().execute({ ...context, inputBudget: { maxBytes: input.length - 1,
    check(bytes) { if (bytes >= input.length) throw new Error("caller byte ceiling"); } } })).rejects.toThrow("caller byte ceiling");
  expect(await readFuseFile(fs, "/out.sun")).toEqual(original);
});
