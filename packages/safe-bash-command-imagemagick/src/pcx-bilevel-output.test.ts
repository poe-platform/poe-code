import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { decodeImage } from "@poe-code/image-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "../../../tests/fixtures/media/pcx-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: magick in.ppm -type Bilevel out.pcx, recorded twice.
const input = Buffer.concat([Buffer.from("P6\n7 2\n255\n"), Buffer.from(fixtures.bilevel.rgb, "hex")]);
const native = Buffer.from(fixtures.bilevel.pcx, "hex");

for (const mode of ["sync", "buffered", "retained"] as const) {
  it.each([["-type", "Bilevel"], ["-monochrome"], ["-type", "Palette"]])(`writes native single-plane bilevel PCX (${mode}, %j)`, async (...options) => {
    const files = new Map<string, Uint8Array>([["/in.ppm", input]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.ppm", input);
    const args = ["/in.ppm", ...options, "/out.pcx"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const bytes = mode === "retained" ? await readFuseFile(fs, "/out.pcx") : files.get("/out.pcx")!;
    expect(bytes.subarray(0, 16)).toEqual(new Uint8Array(native.subarray(0, 16)));
    expect(bytes[65]).toBe(1);
    expect(bytes.subarray(16, 64)).toEqual(new Uint8Array(native.subarray(16, 64)));
    expect(Buffer.from(decodeImage(bytes).data.filter((_, i) => i % 4 !== 3)).toString("hex")).toBe(fixtures.bilevel.rgb);
    // Decode the short raster independently: native PCX uses set bits for black.
    const stride = new DataView(bytes.buffer, bytes.byteOffset).getUint16(66, true), samples: number[] = [];
    for (let offset = 128; samples.length < stride * 2;) {
      const value = bytes[offset++]!;
      if (value >= 192) samples.push(...Array<number>(value & 63).fill(bytes[offset++]!));
      else samples.push(value);
    }
    expect(samples[0]).toBe(0xe2);
    expect(samples[stride]).toBe(0x54);
  });

  it(`preserves output when the caller pixel ceiling is exceeded (${mode})`, async () => {
    const original = new TextEncoder().encode("KEEP"), files = new Map<string, Uint8Array>([["/in.ppm", input], ["/out.pcx", original]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["-limit", "area", "13", "-limit", "disk", "0", "/in.ppm", "-type", "Bilevel", "/out.pcx"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("resource limit");
    expect(mode === "retained" ? await readFuseFile(fs, "/out.pcx") : files.get("/out.pcx")).toEqual(original);
  });
}

it("preserves output when configured or caller input bytes are exceeded", async () => {
  const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode("KEEP");
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.ppm", input);
  await writeFuseFile(fs, "/out.pcx", original);
  const context = { command: "magick", args: createCommandArguments(["/in.ppm", "-type", "Bilevel", "/out.pcx"]).args,
    cwd: "/", env: {}, fs, stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { write: async () => {} }, stderr: { write: async () => {} } };
  await expect(createMagickCommand({ limits: { maxInputBytes: input.length - 1 } }).execute(context)).rejects.toThrow("input byte limit");
  await expect(createMagickCommand().execute({ ...context, inputBudget: { maxBytes: input.length - 1,
    check(bytes) { if (bytes >= input.length) throw new Error("caller byte ceiling"); } } })).rejects.toThrow("caller byte ceiling");
  expect(await readFuseFile(fs, "/out.pcx")).toEqual(original);
});
