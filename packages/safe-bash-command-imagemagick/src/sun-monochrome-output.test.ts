import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, recorded twice; RGBA independently read by ffmpeg.
const input = Buffer.from("50370a574944544820380a48454947485420320a444550544820330a4d415856414c203235350a5455504c54595045205247420a454e444844520a000000000000000000ffffffffffffffffff000000000000000000ffffff000000ffffff000000ffffff000000ffffff", "hex");
const native = "59a66a9500000008000000020000000100000004000000010000000000000000e300aa00";
const rgba = Buffer.from("000000ff000000ff000000ffffffffffffffffffffffffff000000ff000000ff000000ffffffffff000000ffffffffff000000ffffffffff000000ffffffffff", "hex");

for (const mode of ["sync", "buffered", "retained"] as const) {
  it.each([8, 7])(`writes packed monochrome Sun rows (${mode}, width %i)`, async width => {
    const args = ["/in.pam", "-type", "Bilevel", ...(width === 7 ? ["-crop", "7x2+0+0", "+repage"] : []), "/out.sun"];
    const files = new Map<string, Uint8Array>([["/in.pam", input]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.pam", input);
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    const bytes = mode === "retained" ? await readFuseFile(fs, "/out.sun") : files.get("/out.sun")!;
    const header = new DataView(bytes.buffer, bytes.byteOffset, 32);
    expect(Array.from({ length: 8 }, (_, i) => header.getUint32(i * 4))).toEqual([0x59a66a95, width, 2, 1, 4, 1, 0, 0]);
    expect(bytes.length).toBe(36);
    if (width === 8) expect(Buffer.from(bytes).toString("hex")).toBe(native);
    // Black is one, MSB first; each packed row occupies two bytes.
    for (let y = 0; y < 2; y++) {
      for (let x = 0; x < width; x++) {
        const value = bytes[32 + y * 2]! & (0x80 >> x) ? 0 : 255;
        expect([value, value, value, 255]).toEqual([...rgba.subarray((y * 8 + x) * 4, (y * 8 + x + 1) * 4)]);
      }
      expect(bytes[33 + y * 2]).toBe(0);
      if (width === 7) expect(bytes[32 + y * 2]! & 1).toBe(0);
    }
  });

  it(`preserves output when the caller pixel ceiling is exceeded (${mode})`, async () => {
    const original = new TextEncoder().encode("KEEP"), files = new Map<string, Uint8Array>([["/in.pam", input], ["/out.sun", original]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["-limit", "area", "15", "-limit", "disk", "0", "/in.pam", "-type", "Bilevel", "/out.sun"];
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
  const context = { command: "magick", args: createCommandArguments(["/in.pam", "-type", "Bilevel", "/out.sun"]).args,
    cwd: "/", env: {}, fs, stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { write: async () => {} }, stderr: { write: async () => {} } };
  await expect(createMagickCommand({ limits: { maxInputBytes: input.length - 1 } }).execute(context)).rejects.toThrow("input byte limit");
  await expect(createMagickCommand().execute({ ...context, inputBudget: { maxBytes: input.length - 1,
    check(bytes) { if (bytes >= input.length) throw new Error("caller byte ceiling"); } } })).rejects.toThrow("caller byte ceiling");
  expect(await readFuseFile(fs, "/out.sun")).toEqual(original);
});
