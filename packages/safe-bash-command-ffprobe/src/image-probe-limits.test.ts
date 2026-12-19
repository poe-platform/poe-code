import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import cases from "../../mp4-ast/src/fixtures/image-probe-limits.json" with { type: "json" };
import tga from "../../mp4-ast/src/fixtures/tga-codec.json" with { type: "json" };
import exr from "../../mp4-ast/src/fixtures/exr-codec.json" with { type: "json" };

// Recorded still images and dimensions from FFprobe WASM 5.1.4.
it.each(cases)("probes $name without decoding pixels or consuming frame limits", async ({ name, inputHex, width, height }) => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/in.${name}`, Buffer.from(inputHex, "hex"));
    let unrestricted: string | undefined;
    for (const limits of [undefined, { maxFrames: 0, maxPixelsPerFrame: 0 }]) {
      let stdout = "", stderr = "";
      const onMetrics = vi.fn();
      const result = await createFfprobeCommand({ limits, onMetrics }).execute({
        command: "ffprobe", ...createCommandArguments([
          "-v", "error", "-show_entries", "stream=index,codec_type,width,height", "-of", "json", `/in.${name}`
        ]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      expect(JSON.parse(stdout).streams).toEqual([{ index: 0, codec_type: "video", width, height }]);
      expect(onMetrics).toHaveBeenCalledWith(expect.objectContaining({ decodedFrames: 0 }));
      if (limits === undefined) unrestricted = stdout;
      else expect(stdout).toBe(unrestricted);
    }
  } finally { await fs.destroy(); }
});

it.each([
  { name: "tga", inputHex: tga[0]!.inputHex },
  { name: "exr", inputHex: exr[0]!.inputHex }
])("still rejects decoded $name frames exceeding quotas without output", async ({ name, inputHex }) => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/in.${name}`, Buffer.from(inputHex, "hex"));
    for (const limits of [{ maxFrames: 0 }, { maxPixelsPerFrame: 1 }]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand({ limits }).execute({
        command: "ffprobe", ...createCommandArguments([
          "-v", "error", "-show_entries", "stream=index,codec_type", "-of", "json", `/in.${name}`
        ]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode).toBe(1);
      expect(stderr).toContain(Object.keys(limits)[0]);
      expect(stdout).toBe("");
    }
  } finally { await fs.destroy(); }
});
