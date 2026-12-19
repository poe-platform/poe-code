import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

it("reports encoded Opus durations without changing timestamps or discard padding", async () => {
  const bytes = readFileSync(new URL("./fixtures/mp4-ast/opus-delay.webm", import.meta.url));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.webm", bytes);
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand({ limits: {
    maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000
  } }).execute({
    command: "ffprobe", ...createCommandArguments([
      "-v", "error", "-select_streams", "a", "-show_entries",
      "packet=pts,dts,duration:packet_side_data=side_data_type,skip_samples,discard_padding",
      "-of", "json", "/in.webm"
    ]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  // Compact recorded FFprobe 5.1.4 rows, including the rounded first timestamp
  // and the final packet whose playback is trimmed by 648 samples.
  expect(JSON.parse(output)).toEqual({ packets: Array.from({ length: 51 }, (_, index) => ({
    pts: index === 0 ? -7 : index * 20 - 6,
    dts: index === 0 ? -7 : index * 20 - 6,
    duration: 20,
    ...(index === 50 ? { side_data_list: [{ side_data_type: "Skip Samples", skip_samples: 0, discard_padding: 648 }] } : {})
  })) });
});
