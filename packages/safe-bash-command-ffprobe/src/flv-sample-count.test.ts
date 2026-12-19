import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

it("reports integer AAC sample counts from FLV within the input budgets", async () => {
  const bytes = readFileSync(new URL("./fixtures/mp4-ast/aac-lc.flv", import.meta.url));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.flv", bytes);
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand({ limits: {
    maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000
  } }).execute({
    command: "ffprobe", ...createCommandArguments([
      "-v", "error", "-select_streams", "a", "-show_entries", "frame=nb_samples", "-of", "json", "/in.flv"
    ]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  // Recorded FFprobe 5.1.4: 88 AAC-LC frames, each decoding to 1024 samples.
  const frames = JSON.parse(output).frames;
  expect(frames).toHaveLength(88);
  for (const frame of frames) expect(frame).toEqual({ nb_samples: 1024 });
});
