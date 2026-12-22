import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, recorded twice; RGBA independently verified by ffmpeg.
const input = Buffer.from("59a66a950000000800000002000000080000001000000001000000010000000cf0033c2d11802dbc1e7fd38000000003030302020003020100030201", "hex");
const expected = "f0111efff0111efff0111eff2dbc80ff2dbc80ff2dbc80ff3c2dd3ff3c2dd3fff0111eff2dbc80ff3c2dd3ff03807ffff0111eff2dbc80ff3c2dd3ff03807fff";
const args = ["/in.sun", "-depth", "8", "rgba:/out.raw"];

for (const mode of ["sync", "buffered", "retained"] as const) {
  it(`reads indexed Sun colors and preserves output on a pixel ceiling failure (${mode})`, async () => {
    const original = new TextEncoder().encode("KEEP");
    const files = new Map<string, Uint8Array>([["/in.sun", input], ["/out.raw", original]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const limited = ["-limit", "area", "15", "-limit", "disk", "0", ...args];
    const failure = mode === "sync" ? runMagickCliSync(limited, files)
      : await runMagickCli(limited, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(failure.exitCode).toBe(1);
    expect(failure.stderr).toContain("resource limit");
    expect(mode === "retained" ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")).toEqual(original);
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(Buffer.from(mode === "retained" ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!).toString("hex")).toBe(expected);
  });
}

it("preserves output under configured and caller byte ceilings", async () => {
  const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode("KEEP");
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.sun", input);
  await writeFuseFile(fs, "/out.raw", original);
  const context = { command: "magick", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { write: async () => {} }, stderr: { write: async () => {} } };
  await expect(createMagickCommand({ limits: { maxInputBytes: input.length - 1 } }).execute(context)).rejects.toThrow("input byte limit");
  await expect(createMagickCommand().execute({ ...context, inputBudget: { maxBytes: input.length - 1,
    check(bytes) { if (bytes >= input.length) throw new Error("caller byte ceiling"); } } })).rejects.toThrow("caller byte ceiling");
  expect(await readFuseFile(fs, "/out.raw")).toEqual(original);
});
