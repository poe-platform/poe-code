import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import fixture from "./fixtures/flac-comment-selection.json" with { type: "json" };

for (const length of [256, 1024, 4096, 16384, 32768]) for (const selected of [
  ...fixture.cases,
  ...(length === 32768 ? [{ entries: "format_tags=title", output: JSON.stringify({ format: { tags: { TITLE: "x".repeat(length) } } }, null, 4) + "\n" }] : [])
]) {
  it(`skips a ${length}-byte unselected FLAC title for ${selected.entries}`, async () => {
    const prefix = Buffer.from(fixture.prefixHex, "hex"), suffix = Buffer.from(fixture.suffixHex, "hex");
    const bytes = Buffer.concat([prefix, Buffer.alloc(length, 120), suffix]);
    bytes.writeUIntBE(length + 34, 43, 3);
    bytes.writeUInt32LE(length + 6, 58);
    const base = createMemoryFuseFileSystem();
    await writeFuseFile(base, "/in.flac", bytes);
    let overlap = 0, output = "", diagnostic = "";
    const handles = new Set<Awaited<ReturnType<typeof base.open>>>();
    const fs = new Proxy(base, { get(target, key) {
      if (key === "open") return async (...args: Parameters<typeof base.open>) => {
        const handle = await target.open(...args); handles.add(handle); return handle;
      };
      if (key === "read") return async (...args: Parameters<typeof base.read>) => {
        const result = await target.read(...args);
        if (handles.has(args[1])) {
          const start = Number(args[2]);
          overlap += Math.max(0, Math.min(start + result.length, prefix.length + length) - Math.max(start, prefix.length));
        }
        return result;
      };
      if (key === "release") return async (...args: Parameters<typeof base.release>) => {
        handles.delete(args[1]); await target.release(...args);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    } });
    try {
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(["-v", "error", "-show_entries", selected.entries, "-of", "json", "/in.flac"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(output).toBe(selected.output);
      if (selected.entries === "format_tags=title") expect(overlap).toBeGreaterThanOrEqual(length);
      else expect(overlap).toBeLessThanOrEqual(64);
      expect(handles.size).toBe(0);
    } finally { await base.destroy(); }
  });
}

for (const fault of ["cancel", "read", "cpu"] as const) it(`retires FLAC tag storage after ${fault} during key lookahead`, async () => {
  const bytes = Buffer.concat([Buffer.from(fixture.prefixHex, "hex"), Buffer.alloc(256, 120), Buffer.from(fixture.suffixHex, "hex")]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.flac", bytes);
  const controller = new AbortController(), failure = new Error("FLAC key read interrupted");
  const read = fs.read.bind(fs);
  let elapsed = 0, reached = false, output = "", diagnostic = "";
  const clock = vi.spyOn(Date, "now").mockImplementation(() => elapsed);
  fs.read = async (...args) => {
    const chunk = await read(...args);
    if (args[2] === 62n) {
      reached = true;
      if (fault === "cancel") controller.abort(failure);
      if (fault === "read") throw failure;
      elapsed = 2;
    }
    return chunk;
  };
  try {
    const execution = createFfprobeCommand({ limits: { maxCpuMs: 1 } }).execute({
      command: "ffprobe", ...createCommandArguments(["-show_entries", "format_tags=artist", "-of", "json", "/in.flac"]),
      cwd: "/", env: {}, fs, signal: controller.signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    if (fault === "cancel") await expect(execution).rejects.toThrow(failure);
    else {
      expect(await execution).toEqual({ exitCode: 1 });
      expect(diagnostic).toContain(fault === "cpu" ? "maxCpuMs" : failure.message);
    }
    expect(reached).toBe(true);
    expect(output).toBe("");
    expect(await readFuseDirectory(fs, "/")).toEqual([expect.objectContaining({ name: new TextEncoder().encode("in.flac"), type: "file" })]);
  } finally { clock.mockRestore(); await fs.destroy(); }
});
