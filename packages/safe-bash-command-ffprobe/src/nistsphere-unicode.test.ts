import { expect, it } from "vitest";
import type { MediaResourceLimits } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe WASM 5.1.4: 100 silent mono PCM16 samples at 8 kHz.
const expected = { format: { tags: { speaker: "René" } } };
function sphere(order: string) {
  const bytes = Buffer.alloc(1224);
  bytes.fill(32, 0, 1024);
  bytes.write(`NIST_1A\n   1024\nchannel_count -i 1\nsample_rate -i 8000\nsample_count -i 100\nsample_n_bytes -i 2\nsample_byte_format -s2 ${order}\nsample_coding -s3 pcm\nspeaker -s5 René\nend_head\n`);
  return bytes;
}

async function probe(bytes: Uint8Array, args: string[], limits: MediaResourceLimits = {}) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.sph", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const order of ["01", "10"]) for (const explicit of [false, true]) {
  it(`matches recorded UTF-8 NIST tags, byte order ${order}, explicit=${explicit}`, async () => {
    const bytes = sphere(order);
    const args = ["-v", "error", ...(explicit ? ["-f", "nistsphere"] : []),
      "-show_entries", "format_tags", "-of", "json", "/in.sph"];
    const result = await probe(bytes, args);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual(expected);
    if (!explicit && order === "01") {
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
    }
  });
}

it("retains input, memory, output and CPU bounds when probing UTF-8 NIST tags", async () => {
  const bytes = sphere("01");
  const args = ["-v", "error", "-show_entries", "format_tags", "-of", "json", "/in.sph"];
  for (const [limit, value] of Object.entries({ maxInputBytes: 1223, maxMemoryBytes: 2047, maxOutputBytes: 1 })) {
    const result = await probe(bytes, args, { [limit]: value });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(limit);
    expect(result.stdout).toBe("");
  }
  await expect(probe(bytes, args, { maxCpuMs: -1 })).rejects.toThrow("maxCpuMs");
});
