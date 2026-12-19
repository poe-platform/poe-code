import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

it("projects decoded Matroska Opus sample counts under bounded command limits", async () => {
  const bytes = readFileSync(new URL("./fixtures/mp4-ast/opus-padding-mono.webm", import.meta.url));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.webm", bytes);
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand({ limits: {
    maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000
  } }).execute({
    command: "ffprobe", ...createCommandArguments([
      "-v", "error", "-select_streams", "a", "-show_entries", "frame=nb_samples", "-of", "json", "/in.webm"
    ]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  // Recorded FFprobe 5.1.4 rows: 312 pre-skip and 648 discarded samples.
  expect(JSON.parse(output)).toEqual({ frames: [648, ...Array<number>(49).fill(960), 312].map(nb_samples => ({ nb_samples })) });
});
