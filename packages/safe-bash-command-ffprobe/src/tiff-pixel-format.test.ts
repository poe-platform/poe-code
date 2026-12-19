import { expect, it } from "vitest";
import type { MediaResourceLimits } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Independent 4x2, uncompressed, big-endian RGBA16 TIFF; recorded FFprobe 5.1.4 result.
const bytes = Buffer.from("4d4d002a00000008000b01000004000000010000000401010004000000010000000201020003000000040000009201030003000000010001000001060003000000010002000001110004000000010000009a011500030000000100040000011600040000000100000002011700040000000100000040011c00030000000100010000015200030000000100020000000000000010001000100010000006a40d4813ec1a90213427d82e7c35203bc44268490c4fb056545cf8639c6a4070e477887e2c84d08b74921898bc9f60a604aca8b34cb9f0c094c738cddc", "hex");
const args = ["-v", "error", "-show_entries", "stream=pix_fmt:frame=pix_fmt", "-of", "json", "/in.tif"];
const expected = {
  frames: [{ pix_fmt: "rgba64be" }], programs: [], stream_groups: [], streams: [{ pix_fmt: "rgba64be" }]
};

async function probe(limits: MediaResourceLimits = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, args.at(-1)!, bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs, signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

it("preserves TIFF precision, alpha and byte order in command and synchronous probe output", async () => {
  const result = await probe();
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(JSON.parse(result.stdout)).toEqual(expected);
  expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
});

it("retains TIFF input, output, memory, CPU and cancellation limits", async () => {
  for (const [limit, value] of Object.entries({ maxInputBytes: bytes.length - 1, maxOutputBytes: 32, maxMemoryBytes: 1 })) {
    const result = await probe({ [limit]: value });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(limit);
    expect(result.stdout).toBe("");
  }
  await expect(probe({ maxCpuMs: -1 })).rejects.toThrow("maxCpuMs");
  await expect(probe({}, AbortSignal.abort())).rejects.toThrow(/abort/i);
});
