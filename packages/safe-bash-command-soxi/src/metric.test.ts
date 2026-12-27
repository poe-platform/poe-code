import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished } from "vitest";
import { createSoxiCommand } from "./index.js";

it.each([
  { samples: 256, size: "300", rate: "75.0k" },
  { samples: 956, size: "1.00k", rate: "66.9k" },
  { samples: 1056, size: "1.10k", rate: "66.7k" }
])("preserves metric precision through the published SoX dependency: $size", async ({ samples, size, rate }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(samples)] }, { bitsPerSample: 8 });
  await writeFuseFile(fs, "/clip.wav", bytes);
  for (const flags of [["-B"], []]) {
    let stdout = "", stderr = "";
    const result = await createSoxiCommand().execute({
      args: [...flags, "clip.wav"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { write: async (data: Uint8Array) => { stdout += new TextDecoder().decode(data); } },
      stderr: { write: async (data: Uint8Array) => { stderr += new TextDecoder().decode(data); } }
    } as unknown as CommandContext);
    expect(result.exitCode).toBe(0);
    expect(stderr).toBe("");
    if (flags.length) expect(stdout).toBe(`${rate}\n`);
    else expect(stdout).toContain(`File Size      : ${size}\nBit Rate       : ${rate}\n`);
  }
});
