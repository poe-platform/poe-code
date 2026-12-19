import { expect, it } from "vitest";
import type { MediaResourceLimits } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import images from "./fixtures/image-probe.json" with { type: "json" };

async function probe(format: string, args: string[], limits: MediaResourceLimits, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, `/in.${format}`, Buffer.from(images[format as keyof typeof images], "hex"));
  let stdout = "", stderr = "";
  try {
    const result = await createFfprobeCommand({ limits }).execute({
      command: "ffprobe", ...createCommandArguments(["-v", "error", ...args, "-of", "json", `/in.${format}`]),
      cwd: "/", env: {}, fs, signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const format of Object.keys(images)) {
  it(`reports ${format} dimensions and normal metadata without allocating decoded pixels`, async () => {
    for (const args of [["-show_entries", "stream=width,height"], ["-show_streams", "-show_format", "-show_frames", "-show_packets"]]) {
      const control = await probe(format, args, { maxMemoryBytes: 8 * 1024 * 1024 });
      const Native = globalThis.Uint8Array;
      const allocations: number[] = [];
      globalThis.Uint8Array = new Proxy(Native, { construct(target, args) {
        if (typeof args[0] === "number") allocations.push(args[0]);
        return Reflect.construct(target, args);
      } });
      try {
        const result = await probe(format, args, { maxMemoryBytes: 25599 });
        expect(result).toEqual(control);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(JSON.parse(result.stdout).streams).toEqual([expect.objectContaining({ width: 80, height: 80 })]);
      } finally { globalThis.Uint8Array = Native; }
      expect(allocations).not.toContain(80 * 80 * 4);
    }
  });

  it(`retains ${format} input, output, memory and CPU limits`, async () => {
    for (const [limit, value] of Object.entries({
      maxInputBytes: images[format as keyof typeof images].length / 2 - 1,
      maxOutputBytes: 32, maxMemoryBytes: 1
    })) {
      const result = await probe(format, ["-show_entries", "stream=width,height"], { [limit]: value });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(limit);
      expect(result.stdout).toBe("");
    }
    await expect(probe(format, ["-show_streams"], { maxCpuMs: -1 }))
      .rejects.toThrow("maxCpuMs");
  });

  it(`honors cancellation of ${format} probes`, async () => {
    await expect(probe(format, ["-show_streams"], {}, AbortSignal.abort()))
      .rejects.toThrow(/abort/i);
  });
}
