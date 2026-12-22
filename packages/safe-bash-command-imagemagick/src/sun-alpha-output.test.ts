import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

import fixture from "../../../tests/fixtures/media/sun-alpha-output.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI, recorded twice; expected RGBA matches IM7 readback.
const input = Buffer.from(fixture.case.files["/in.pam"], "hex");

for (const mode of ["sync", "buffered", "retained"] as const) {
  it(`preserves alpha and hidden RGB in 32-bit Sun output (${mode})`, async () => {
    const files = new Map<string, Uint8Array>([["/in.pam", input]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.pam", input);
    const result = mode === "sync" ? runMagickCliSync(fixture.case.args, files)
      : await runMagickCli(fixture.case.args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toEqual({ exitCode: fixture.native[0], stdout: "", stderr: fixture.native[2] });
    const bytes = mode === "retained" ? await readFuseFile(fs, "/out.sun") : files.get("/out.sun")!;
    const header = new DataView(bytes.buffer, bytes.byteOffset, 32);
    expect(Array.from({ length: 8 }, (_, i) => header.getUint32(i * 4))).toEqual([0x59a66a95, 8, 2, 32, 64, 3, 0, 0]);
    expect(Buffer.from(bytes).toString("hex")).toBe(fixture.native[1]);
    // Read ARGB independently of the production Sun decoder.
    const rgba: number[] = [];
    for (let offset = 32; offset < bytes.length; offset += 4)
      rgba.push(bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!, bytes[offset]!);
    expect(Buffer.from(rgba).toString("hex")).toBe(fixture.expectedRGBA);
  });

  it(`preserves output when the caller pixel ceiling is exceeded (${mode})`, async () => {
    const original = new TextEncoder().encode("KEEP"), files = new Map<string, Uint8Array>([["/in.pam", input], ["/out.sun", original]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["-limit", "area", "15", "-limit", "disk", "0", "/in.pam", "/out.sun"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("resource limit");
    expect(mode === "retained" ? await readFuseFile(fs, "/out.sun") : files.get("/out.sun")).toEqual(original);
  });
}

it("preserves output when byte ceilings are exceeded or the caller cancels", async () => {
  const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode("KEEP");
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.pam", input);
  await writeFuseFile(fs, "/out.sun", original);
  const context = { command: "magick", args: createCommandArguments(["/in.pam", "/out.sun"]).args,
    cwd: "/", env: {}, fs, stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { write: async () => {} }, stderr: { write: async () => {} } };
  await expect(createMagickCommand({ limits: { maxInputBytes: input.length - 1 } }).execute(context)).rejects.toThrow("input byte limit");
  await expect(createMagickCommand().execute({ ...context, inputBudget: { maxBytes: input.length - 1,
    check(bytes) { if (bytes >= input.length) throw new Error("caller byte ceiling"); } } })).rejects.toThrow("caller byte ceiling");
  const controller = new AbortController(), reason = new Error("caller cancelled Sun output");
  controller.abort(reason);
  await expect(createMagickCommand().execute({ ...context, signal: controller.signal })).rejects.toThrow(reason);
  expect(await readFuseFile(fs, "/out.sun")).toEqual(original);
});
